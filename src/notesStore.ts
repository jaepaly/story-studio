// 메모 파일 읽고 쓰기(node 전용). 서버와 명령줄이 함께 쓴다.
// 고치기는 늘 '지금 디스크에 있는 파일'에 한 가지 동작(추가·상태·답·수정·삭제)을 얹는 식이라,
// 에이전트가 그사이 다른 메모에 답을 달았어도 서로 덮어쓰지 않는다.
// 같은 메모를 양쪽이 고친 경우만 충돌(409)로 돌려준다.

import fs from 'node:fs';
import path from 'node:path';
import type { ProjectConfig } from './project.js';
import {
  newNoteId, nodeAt, nodeRanges, noteRev, nowStamp, parseNotes, refreshLine, resolveAnchor, serializeNotes,
  NOTE_AUTHORS, NOTE_STATUSES, type Note, type NoteAuthor, type NotesParseError, type NoteStatus, type Resolved,
} from './notes.js';

export const DEFAULT_NOTES_PATH = '메모.md';

export class NotesError extends Error {
  constructor(public status: number, message: string, public detail?: unknown) { super(message); }
}

export interface NoteView extends Note { rev: string; resolved: Resolved }
export interface NotesData { path: string; exists: boolean; errors: NotesParseError[]; notes: NoteView[] }

export type NoteOp =
  | { op: 'add'; file: string; line: number; node?: string; anchor?: string; text: string; author?: NoteAuthor }
  | { op: 'status'; id: string; status: NoteStatus; rev?: string }
  | { op: 'reply'; id: string; text: string; author?: NoteAuthor }
  | { op: 'edit'; id: string; text: string; rev?: string }
  | { op: 'delete'; id: string; rev?: string };

function isUnder(base: string, target: string) {
  const r = path.relative(base, target);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

/** 프로젝트 안 경로만. .git·node_modules·.story-studio(판 보관) 아래와 링크로 밖에 나가는 것도 막는다. */
export function safePath(root: string, rel: string): string {
  if (!rel) throw new NotesError(400, '파일 경로가 없습니다.');
  const abs = path.resolve(root, rel);
  if (!isUnder(root, abs) || abs === path.resolve(root)) throw new NotesError(403, `프로젝트 폴더 밖 파일입니다: ${rel}`);
  if (path.relative(root, abs).split(path.sep).some((p) => /^(\.git|node_modules|\.story-studio)$/iu.test(p))) throw new NotesError(403, `다룰 수 없는 폴더입니다: ${rel}`);
  let probe = abs;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  if (!isUnder(fs.realpathSync(root), fs.realpathSync(probe))) throw new NotesError(403, '링크를 따라가면 프로젝트 폴더 밖입니다.');
  return abs;
}

export function notesRelPath(config: ProjectConfig): string {
  return (config.메모 || DEFAULT_NOTES_PATH).split(/[\\/]+/u).filter((p) => p && p !== '.').join('/');
}

function readText(abs: string): string | undefined {
  try {
    const raw = fs.readFileSync(abs);
    const text = raw.toString('utf8');
    return Buffer.from(text, 'utf8').equals(raw) ? text : undefined;
  } catch { return undefined; }
}

interface Loaded { rel: string; abs: string; exists: boolean; eol: string; notes: Note[]; errors: NotesParseError[] }

function load(root: string, config: ProjectConfig): Loaded {
  const rel = notesRelPath(config);
  const abs = safePath(root, rel);
  if (!fs.existsSync(abs)) return { rel, abs, exists: false, eol: '\n', notes: [], errors: [] };
  const src = readText(abs);
  if (src === undefined) return { rel, abs, exists: true, eol: '\n', notes: [], errors: [{ line: 1, message: 'UTF-8 이 아닌 파일이라 읽지 않았습니다.' }] };
  const { notes, errors } = parseNotes(src);
  return { rel, abs, exists: true, eol: src.includes('\r\n') ? '\r\n' : '\n', notes, errors };
}

/** 메모가 가리키는 파일을 한 번씩만 읽어 줄을 다시 찾는다 */
function makeResolver(root: string) {
  const cache = new Map<string, { content?: string; ranges: ReturnType<typeof nodeRanges> }>();
  return (n: Note): Resolved => {
    let c = cache.get(n.file);
    if (!c) {
      let content: string | undefined;
      try { content = readText(safePath(root, n.file)); } catch { content = undefined; }
      c = { content, ranges: content === undefined ? [] : nodeRanges(content, n.file) };
      cache.set(n.file, c);
    }
    return resolveAnchor(n, c.content, c.ranges);
  };
}

function view(notes: Note[], resolve: (n: Note) => Resolved): NoteView[] {
  return notes.map((n) => ({ ...n, rev: noteRev(n), resolved: resolve(n) }));
}

export function readNotes(root: string, config: ProjectConfig): NotesData {
  const l = load(root, config);
  return { path: l.rel, exists: l.exists, errors: l.errors, notes: view(l.notes, makeResolver(root)) };
}

/** id 는 앞 몇 글자만 써도 된다(하나로 정해질 때) */
export function findNote(notes: Note[], id: string): Note {
  const exact = notes.find((n) => n.id === id);
  if (exact) return exact;
  const pre = notes.filter((n) => n.id.startsWith(id));
  if (pre.length === 1) return pre[0]!;
  if (pre.length > 1) throw new NotesError(400, `"${id}" 로 시작하는 메모가 여럿입니다: ${pre.map((n) => n.id).join(', ')}`);
  throw new NotesError(404, `메모 ${id} 가 없습니다. 그사이 지워졌을 수 있습니다.`);
}

function asAuthor(v: unknown): NoteAuthor | undefined {
  return (NOTE_AUTHORS as readonly unknown[]).includes(v) ? (v as NoteAuthor) : undefined;
}

/** 지금 디스크의 메모 파일에 동작 하나를 얹어 저장하고, 새 목록을 돌려준다. */
export function applyNoteOp(root: string, config: ProjectConfig, op: NoteOp, now = new Date()): NotesData & { id: string } {
  const l = load(root, config);
  if (l.errors.length) {
    const e = l.errors[0]!;
    throw new NotesError(422, `${l.rel} ${e.line}번째 줄: ${e.message} 파일을 고친 뒤 다시 해 주세요(덮어쓰지 않았습니다).`, { errors: l.errors });
  }
  const resolve = makeResolver(root);
  let notes = [...l.notes];
  let id: string;
  const stale = (n: Note, rev?: string) => {
    if (rev && rev !== noteRev(n)) {
      throw new NotesError(409, `메모 ${n.id} 가 그사이 바깥에서 바뀌었습니다. 다시 불러온 내용을 확인해 주세요.`, readNotes(root, config));
    }
  };

  switch (op.op) {
    case 'add': {
      const text = String(op.text ?? '').trim();
      if (!text) throw new NotesError(400, '메모 내용이 없습니다.');
      const file = String(op.file ?? '').split(/[\\/]+/u).filter((p) => p && p !== '.').join('/');
      const abs = safePath(root, file);
      const line = Math.floor(Number(op.line));
      if (!Number.isFinite(line) || line < 1) throw new NotesError(400, '줄 번호가 올바르지 않습니다.');
      let anchor = typeof op.anchor === 'string' ? op.anchor : undefined;
      let node = typeof op.node === 'string' && op.node ? op.node : undefined;
      if (anchor === undefined || (node === undefined && file.endsWith('.yarn'))) {
        const content = readText(abs);
        if (content === undefined) throw new NotesError(404, `${file} 를 읽지 못했습니다.`);
        anchor ??= content.split(/\r\n|\r|\n/u)[line - 1] ?? '';
        node ??= nodeAt(nodeRanges(content, file), line);
      }
      id = newNoteId(notes.map((n) => n.id));
      notes.push({
        id, file, node, line, anchor: anchor.replace(/\s+/gu, ' ').trim(), text, status: '열림',
        createdAt: nowStamp(now), author: asAuthor(op.author), replies: [],
      });
      break;
    }
    case 'status': {
      if (!(NOTE_STATUSES as readonly string[]).includes(op.status)) throw new NotesError(400, `모르는 상태: ${op.status}`);
      const n = findNote(notes, op.id); stale(n, op.rev); id = n.id;
      let next: Note = { ...n, status: op.status };
      // 다시 열 때는 지금 줄 글을 새 기준으로 삼는다(바뀐 결과를 이미 본 뒤라서)
      if (op.status === '열림' && n.status !== '열림') {
        const r = resolve(n);
        if ((r.state === 'changed' || r.state === 'moved') && r.current !== undefined) next = { ...next, anchor: r.current, line: r.line };
      }
      notes = notes.map((x) => (x.id === n.id ? next : x));
      break;
    }
    case 'reply': {
      const text = String(op.text ?? '').trim();
      if (!text) throw new NotesError(400, '답 내용이 없습니다.');
      const n = findNote(notes, op.id); id = n.id;
      const reply = { at: nowStamp(now), text, ...(asAuthor(op.author) ? { author: asAuthor(op.author) } : {}) };
      notes = notes.map((x) => (x.id === n.id ? { ...x, replies: [...x.replies, reply] } : x));
      break;
    }
    case 'edit': {
      const text = String(op.text ?? '').trim();
      if (!text) throw new NotesError(400, '메모 내용이 없습니다.');
      const n = findNote(notes, op.id); stale(n, op.rev); id = n.id;
      notes = notes.map((x) => (x.id === n.id ? { ...x, text } : x));
      break;
    }
    case 'delete': {
      const n = findNote(notes, op.id); stale(n, op.rev); id = n.id;
      notes = notes.filter((x) => x.id !== n.id);
      break;
    }
    default:
      throw new NotesError(400, '모르는 메모 동작입니다.');
  }

  // 저장하는 김에 옮겨 간 줄 번호를 지금 위치로 맞춘다
  notes = notes.map((n) => refreshLine(n, resolve(n)));
  fs.mkdirSync(path.dirname(l.abs), { recursive: true });
  fs.writeFileSync(l.abs, serializeNotes(notes).replace(/\n/gu, l.eol), 'utf8');
  return { path: l.rel, exists: true, errors: [], notes: view(notes, resolve), id };
}
