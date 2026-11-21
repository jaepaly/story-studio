// 로컬 서버. 이 PC(127.0.0.1)에서만 열리고, 프로젝트 폴더 안 파일만 읽고 쓴다.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_NAME, loadConfig, loadProject } from './project.js';
import { applyNoteOp, NotesError, readNotes, type NoteOp } from './notesStore.js';
import { hashText, summarize } from './summary.js';
import { parseYarn } from './yarn/parse.js';
import { diffVersions, getBaseline, listVersions, saveVersion, setBaseline } from './versions.js';
import { exportRoutes } from './export/routes.js';
import { aiRoutes } from './ai/routes.js';
import { findProjects, pickFolder, type FoundProject } from './discover.js';

let discoverCache: { at: number; list: Promise<FoundProject[]> } | undefined;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(HERE, '..', 'web', 'dist');
const HOME_DIR = path.join(os.homedir(), '.story-studio');
const RECENT = path.join(HOME_DIR, '최근프로젝트.json');
const EDITABLE = /\.(yarn|md|json)$/u;

class HttpError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

// ---- 최근 프로젝트 ----
function readRecent(): string[] {
  // 임시 폴더 안 프로젝트(시험용)는 목록에 띄우지 않는다
  const tmp = path.resolve(os.tmpdir()).toLowerCase() + path.sep;
  try {
    return (JSON.parse(fs.readFileSync(RECENT, 'utf8')) as string[])
      .filter((r) => fs.existsSync(path.join(r, CONFIG_NAME)) && !(path.resolve(r).toLowerCase() + path.sep).startsWith(tmp));
  } catch { return []; }
}
function pushRecent(root: string) {
  const list = [root, ...readRecent().filter((r) => r !== root)].slice(0, 20);
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.writeFileSync(RECENT, JSON.stringify(list, null, 2), 'utf8');
}

// ---- 경로 ----
function projectRoot(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) throw new HttpError(400, '프로젝트 경로가 없습니다.');
  const root = path.resolve(raw);
  if (!fs.existsSync(path.join(root, CONFIG_NAME))) throw new HttpError(404, `${CONFIG_NAME} 이 없는 폴더입니다: ${root}`);
  return root;
}
function isUnder(base: string, target: string) {
  const r = path.relative(base, target);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}
/** 프로젝트 안 경로만 허락한다. 심볼릭 링크·정션을 따라 밖으로 나가는 것도 막는다. */
function inside(root: string, rel: unknown): string {
  if (typeof rel !== 'string' || !rel) throw new HttpError(400, '파일 경로가 없습니다.');
  const abs = path.resolve(root, rel);
  if (!isUnder(root, abs)) throw new HttpError(403, '프로젝트 폴더 밖 파일입니다.');
  if (path.relative(root, abs).split(path.sep).some((p) => /^(\.git|node_modules)$/iu.test(p))) throw new HttpError(403, '다룰 수 없는 폴더입니다.');
  const realRoot = fs.realpathSync(root);
  let probe = abs;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  if (!isUnder(realRoot, fs.realpathSync(probe))) throw new HttpError(403, '링크를 따라가면 프로젝트 폴더 밖입니다.');
  return abs;
}
/** UTF-8 로 온전히 읽히는 파일만 다룬다. 다른 인코딩을 읽고 다시 쓰면 글자가 깨진다. */
function readUtf8(abs: string): string {
  const raw = fs.readFileSync(abs);
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) throw new HttpError(415, 'UTF-8 이 아닌 파일이라 열지 않습니다. 메모장 등에서 UTF-8 로 다시 저장해 주세요.');
  return text;
}

// ---- 바뀜 알림 (Server-Sent Events) ----
const watchers = new Map<string, { watcher: fs.FSWatcher; clients: Set<http.ServerResponse> }>();
function subscribe(root: string, res: http.ServerResponse) {
  let w = watchers.get(root);
  if (!w) {
    let timer: NodeJS.Timeout | undefined;
    const pending = new Set<string>();
    const watcher = fs.watch(root, { recursive: true }, (_e, name) => {
      if (!name) return;
      const n = String(name).split(path.sep).join('/');
      if (n.startsWith('.git/') || n.includes('node_modules/') || n.startsWith('.story-studio/')) return;
      if (!EDITABLE.test(n)) return;
      pending.add(n);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const data = `data: ${JSON.stringify([...pending])}\n\n`;
        pending.clear();
        for (const c of watchers.get(root)?.clients ?? []) c.write(data);
      }, 250);
    });
    w = { watcher, clients: new Set() };
    watchers.set(root, w);
  }
  w.clients.add(res);
  res.on('close', () => {
    w!.clients.delete(res);
    if (!w!.clients.size) { w!.watcher.close(); watchers.delete(root); }
  });
}

// ---- API ----
type Handler = (q: URLSearchParams, body: any, res: http.ServerResponse) => unknown;

const routes: Record<string, Handler> = {
  'GET /api/recent': () => readRecent().map((root) => {
    try { return { root, 이름: JSON.parse(fs.readFileSync(path.join(root, CONFIG_NAME), 'utf8')).이름 ?? path.basename(root) }; } catch { return { root, 이름: path.basename(root) }; }
  }),

  // ---- 프로젝트 찾기 (src/discover.ts) ----
  /** 이 PC에서 story-studio.json 이 있는 폴더를 찾는다. under 가 있으면 그 폴더 안만 찾는다. 1분 동안은 지난 결과를 쓴다 */
  'GET /api/discover': async (q) => {
    const under = q.get('under');
    if (under) {
      const dir = path.resolve(under);
      if (!fs.existsSync(dir)) throw new HttpError(404, '없는 폴더입니다.');
      return findProjects({ starts: [{ dir, depth: 4 }], timeMs: 4000 });
    }
    if (q.get('fresh') || !discoverCache || Date.now() - discoverCache.at > 60_000) {
      discoverCache = { at: Date.now(), list: findProjects() };
    }
    return discoverCache.list;
  },
  /** Windows 폴더 고르기 창 */
  'POST /api/pick-folder': async (_q, b) => {
    const picked = await pickFolder(typeof b.title === 'string' ? b.title : '폴더를 고르세요', typeof b.initial === 'string' ? b.initial : undefined);
    return { path: picked ?? null };
  },

  'POST /api/open': (_q, b) => {
    const root = projectRoot(b.root);
    pushRecent(root);
    return { root };
  },

  /** 새 프로젝트: 빈 폴더(또는 기존 폴더)에 설정 파일과 기본 폴더를 만든다 */
  'POST /api/init': (_q, b) => {
    if (typeof b.root !== 'string' || !b.root) throw new HttpError(400, '폴더 경로가 없습니다.');
    const root = path.resolve(b.root);
    const cfgPath = path.join(root, CONFIG_NAME);
    if (fs.existsSync(cfgPath)) throw new HttpError(409, '이미 프로젝트가 있는 폴더입니다.');
    const 대사 = typeof b.대사 === 'string' && b.대사 ? b.대사 : '대사';
    const 인물 = typeof b.인물 === 'string' && b.인물 ? b.인물 : '인물';
    fs.mkdirSync(path.join(root, 대사), { recursive: true });
    fs.mkdirSync(path.join(root, 인물), { recursive: true });
    const cfg = { 이름: b.이름 || path.basename(root), 대사: [대사], 인물, 시작노드: [], 명령: [], 게임변수: [], 태그: ['line:'] };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    pushRecent(root);
    return { root };
  },

  'GET /api/project': (q) => {
    const p = loadProject(projectRoot(q.get('root')));
    return { ...summarize(p), versions: listVersions(p), baseline: getBaseline(p) };
  },

  /** 저장하지 않은 편집 내용으로 점검·요약만 다시 계산 */
  'POST /api/check': (_q, b) => {
    const root = projectRoot(b.root);
    const overrides: Record<string, string> = {};
    for (const [k, v] of Object.entries(b.overrides ?? {})) { inside(root, k); overrides[k] = String(v); }
    return summarize(loadProject(root, overrides));
  },

  'GET /api/file': (q) => {
    const root = projectRoot(q.get('root'));
    const rel = q.get('path') ?? '';
    const abs = inside(root, rel);
    if (!fs.existsSync(abs)) throw new HttpError(404, '파일이 없습니다.');
    const content = readUtf8(abs);
    return { path: rel, content, hash: hashText(content), parsed: rel.endsWith('.yarn') ? parseYarn(content, rel) : undefined };
  },

  /** 파일 저장. hash 는 불러올 때 받은 값. 그사이 바깥에서 바뀌었으면 409 와 바깥 내용을 돌려준다. */
  'PUT /api/file': (_q, b) => {
    const root = projectRoot(b.root);
    const abs = inside(root, b.path);
    if (!EDITABLE.test(abs)) throw new HttpError(403, '.yarn, .md, .json 파일만 저장합니다.');
    if (typeof b.content !== 'string') throw new HttpError(400, '내용이 없습니다.');
    const exists = fs.existsSync(abs);
    if (exists) {
      const now = readUtf8(abs);
      if (b.hash !== hashText(now) && !b.force) throw new HttpError(409, '그사이 바깥에서 파일이 바뀌었습니다.', { content: now, hash: hashText(now) });
    } else if (b.hash && !b.force) {
      throw new HttpError(409, '그사이 파일이 지워졌습니다.', { content: '', hash: '' });
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, b.content, 'utf8');
    return { hash: hashText(b.content) };
  },

  'GET /api/versions': (q) => {
    const p = loadProject(projectRoot(q.get('root')));
    return { versions: listVersions(p), baseline: getBaseline(p) };
  },
  'POST /api/versions': (_q, b) => {
    const p = loadProject(projectRoot(b.root));
    const v = saveVersion(p, typeof b.label === 'string' ? b.label : '');
    if (!getBaseline(p)) setBaseline(p, v.id);
    return v;
  },
  'POST /api/baseline': (_q, b) => {
    const p = loadProject(projectRoot(b.root));
    setBaseline(p, String(b.id));
    return { baseline: b.id };
  },
  'GET /api/diff': (q) => {
    const p = loadProject(projectRoot(q.get('root')));
    const from = q.get('from') || getBaseline(p) || listVersions(p)[0]?.id;
    if (!from) throw new HttpError(404, '저장한 판이 없습니다.');
    return diffVersions(p, from, q.get('to') || undefined);
  },

  // ---- 줄 메모 (src/notesStore.ts) ----
  'GET /api/notes': (q) => {
    const root = projectRoot(q.get('root'));
    return notesCall(() => readNotes(root, loadConfig(root)));
  },
  /** 동작 하나(add·status·reply·edit·delete)를 지금 디스크 내용에 얹는다. 같은 메모가 그사이 바뀌었으면 409 */
  'POST /api/notes': (_q, b) => {
    const root = projectRoot(b.root);
    return notesCall(() => applyNoteOp(root, loadConfig(root), b as NoteOp));
  },
  // ---- 내보내기 (src/export) ----
  ...exportRoutes({ projectRoot, inside, HttpError }),
  // ---- AI 연결 (src/ai). /api/ai/stream 은 SSE 라 처리 함수가 직접 응답한다 ----
  ...aiRoutes({ projectRoot, inside, HttpError }),
};

function notesCall<T>(f: () => T): T {
  try { return f(); } catch (e) {
    if (e instanceof NotesError) throw new HttpError(e.status, e.message, e.detail);
    throw e;
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2',
};

export function startServer(port: number): Promise<{ port: number; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    try {
      // 다른 사이트가 이 서버를 부르지 못하게: Host 확인 + API 는 전용 머리글 요구
      const host = req.headers.host ?? '';
      if (!/^(127\.0\.0\.1|localhost):\d+$/u.test(host)) throw new HttpError(403, '허용하지 않는 주소입니다.');
      const url = new URL(req.url ?? '/', `http://${host}`);

      if (url.pathname.startsWith('/api/')) {
        if (req.headers['x-story-studio'] !== '1') throw new HttpError(403, '허용하지 않는 요청입니다.');
        if (url.pathname === '/api/events') {
          const root = projectRoot(url.searchParams.get('root'));
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          res.write(': 연결됨\n\n');
          subscribe(root, res);
          return;
        }
        const h = routes[`${req.method} ${url.pathname}`];
        if (!h) throw new HttpError(404, '없는 API 입니다.');
        let body: any = {};
        if (req.method === 'POST' || req.method === 'PUT') {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          const text = Buffer.concat(chunks).toString('utf8');
          body = text ? JSON.parse(text) : {};
        }
        const out = await h(url.searchParams, body, res);
        if (res.headersSent) return; // 파일을 바로 보낸 경우(내보내기)
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out));
        return;
      }

      // 화면 파일
      let file = path.join(WEB_DIST, decodeURIComponent(url.pathname));
      if (!isUnder(WEB_DIST, file)) throw new HttpError(403, '허용하지 않는 경로입니다.');
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_DIST, 'index.html');
      if (!fs.existsSync(file)) throw new HttpError(500, '화면 파일이 없습니다. npm run build 를 먼저 하세요.');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const err = e instanceof HttpError ? e : new HttpError(500, (e as Error).message);
      if (!res.headersSent) res.writeHead(err.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message, ...(err.body ? { detail: err.body } : {}) }));
    }
  });
  return new Promise((resolve, reject) => {
    const tryPort = (p: number, left: number) => {
      server.once('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE' && left > 0) tryPort(p + 1, left - 1); else reject(e);
      });
      server.listen(p, '127.0.0.1', () => resolve({ port: p, close: () => server.close() }));
    };
    tryPort(port, 10);
  });
}
