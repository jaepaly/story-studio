import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, q, watchProject, type DiffResult, type FileData, type ProjectData } from './api';
import { parseYarn } from '../../src/yarn/parse';
import type { Diagnostic } from '../../src/yarn/ast';
import { Editor } from './Editor';
import { ReadView } from './ReadView';
import { Graph } from './Graph';
import { DiffView } from './DiffView';
import { Play } from './Play';
import { fmtDate, speakerColor } from './util';

/** content·saved 는 줄바꿈을 \n 으로 맞춘 글. 저장할 때 원래 줄바꿈(eol)으로 되돌린다. */
interface Buffer { path: string; content: string; saved: string; hash: string; eol: string }

function toBuffer(path: string, raw: string, hash: string): Buffer {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const text = raw.replace(/\r\n?/gu, '\n');
  return { path, content: text, saved: text, hash, eol };
}

/** "./대사/", "대사" 등을 같은 경로로 맞춘다 */
function joinPath(...parts: string[]) {
  return parts.join('/').split(/[\\/]+/u).filter((p) => p && p !== '.').join('/');
}

/** 저장 안 한 내용이 바뀌었는지 가볍게 알아보는 값 */
function quickHash(s: string) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
type Main = '쓰기' | '읽기' | '흐름도' | '비교' | '플레이';
type Side = '대사' | '인물' | '판';
interface Notice { kind: 'conflict' | 'external' | 'error' | 'ok'; text: string; path?: string; theirs?: { content: string; hash: string } }

const SEVERITY = { error: '오류', warning: '경고', info: '참고' } as const;

export function App() {
  const [root, setRoot] = useState(() => new URLSearchParams(location.search).get('root') ?? '');
  if (!root) return <ProjectPicker onOpen={(r) => { history.replaceState(null, '', `?${q({ root: r })}`); setRoot(r); }} />;
  return <Workspace key={root} root={root} onClose={() => { history.replaceState(null, '', '/'); setRoot(''); }} />;
}

// ---------------- 프로젝트 고르기 ----------------
function ProjectPicker({ onOpen }: { onOpen: (root: string) => void }) {
  const [recent, setRecent] = useState<{ root: string; 이름: string }[]>([]);
  const [path, setPath] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newName, setNewName] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { api<{ root: string; 이름: string }[]>('GET', '/api/recent').then(setRecent).catch(() => {}); }, []);
  const open = async (r: string) => {
    try { setErr(''); const o = await api<{ root: string }>('POST', '/api/open', { root: r.trim() }); onOpen(o.root); } catch (e) { setErr((e as Error).message); }
  };
  const create = async () => {
    try { setErr(''); const o = await api<{ root: string }>('POST', '/api/init', { root: newPath.trim(), 이름: newName.trim() }); onOpen(o.root); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="picker">
      <h1>Story Studio</h1>
      <p className="muted">게임 스토리·시나리오 집필 도구. 프로젝트는 <code>story-studio.json</code> 이 있는 폴더입니다.</p>
      {err && <div className="notice error">{err}</div>}
      <h2>최근 프로젝트</h2>
      {recent.length === 0 && <p className="muted">아직 없습니다.</p>}
      <ul className="recent">
        {recent.map((r) => <li key={r.root}><button onClick={() => open(r.root)}><b>{r.이름}</b><span className="muted">{r.root}</span></button></li>)}
      </ul>
      <h2>폴더 열기</h2>
      <div className="row"><input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\Game2" onKeyDown={(e) => e.key === 'Enter' && open(path)} /><button onClick={() => open(path)}>열기</button></div>
      <h2>새 프로젝트</h2>
      <div className="row">
        <input value={newPath} onChange={(e) => setNewPath(e.target.value)} placeholder="폴더 경로" />
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="프로젝트 이름" />
        <button onClick={create}>만들기</button>
      </div>
      <p className="muted">폴더 안에 <code>story-studio.json</code>, <code>대사/</code>, <code>인물/</code> 을 만듭니다. 이미 있는 파일은 건드리지 않습니다.</p>
    </div>
  );
}

// ---------------- 작업 화면 ----------------
function Workspace({ root, onClose }: { root: string; onClose: () => void }) {
  const [data, setData] = useState<ProjectData>();
  const [live, setLive] = useState<{ diagnostics: Diagnostic[] }>();
  const [buffers, setBuffers] = useState<Record<string, Buffer>>({});
  const [current, setCurrent] = useState<string>();
  const [main, setMain] = useState<Main>('쓰기');
  const [side, setSide] = useState<Side>('대사');
  const [jump, setJump] = useState<{ line: number; nonce: number }>();
  const [notice, setNotice] = useState<Notice>();
  const [diff, setDiff] = useState<DiffResult>();
  const [diffFrom, setDiffFrom] = useState<string>();
  const [character, setCharacter] = useState<string>();
  const [newName, setNewName] = useState<{ kind: '대사' | '인물'; value: string }>();
  const [filter, setFilter] = useState<'all' | 'error' | 'warning'>('all');
  const bufRef = useRef(buffers);
  bufRef.current = buffers;

  const reload = useCallback(async () => {
    try {
      setData(await api<ProjectData>('GET', `/api/project?${q({ root })}`));
      // 저장 안 한 편집이 있으면 그 기준 점검을 남겨 둔다
      if (!Object.values(bufRef.current).some((b) => b.content !== b.saved)) setLive(undefined);
    }
    catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  }, [root]);
  useEffect(() => { reload(); }, [reload]);

  const loadFile = useCallback(async (path: string, force = false) => {
    const have = bufRef.current[path];
    if (have && !force) return have;
    const f = await api<FileData>('GET', `/api/file?${q({ root, path })}`);
    const b = toBuffer(path, f.content, f.hash);
    setBuffers((m) => ({ ...m, [path]: b }));
    return b;
  }, [root]);

  const open = useCallback(async (path: string, line?: number, view?: Main) => {
    try {
      await loadFile(path);
      setCurrent(path);
      if (view) setMain(view);
      else setMain((m) => (m === '흐름도' || m === '비교' || m === '플레이' ? '쓰기' : m));
      if (line) setJump({ line, nonce: Date.now() });
    } catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  }, [loadFile]);

  // 바깥(에이전트·다른 편집기)에서 파일이 바뀌면
  useEffect(() => watchProject(root, async (paths) => {
    await reload();
    for (const p of paths) {
      if (!bufRef.current[p]) continue;
      try {
        const f = await api<FileData>('GET', `/api/file?${q({ root, path: p })}`);
        const b = bufRef.current[p]; // 기다리는 사이 친 글이 있을 수 있으니 지금 것을 본다
        if (!b || f.hash === b.hash || savingRef.current.has(p)) continue; // 내가 저장한 것
        if (b.content === b.saved) {
          setBuffers((m) => ({ ...m, [p]: toBuffer(p, f.content, f.hash) }));
          setNotice({ kind: 'ok', text: `바깥에서 바뀐 ${p} 를 다시 불러왔습니다.` });
        } else {
          setNotice({ kind: 'external', path: p, text: `${p} 가 바깥에서 바뀌었습니다. 이 화면에는 저장하지 않은 편집이 있습니다.`, theirs: { content: f.content, hash: f.hash } });
        }
      } catch { /* 지워진 파일 등 */ }
    }
  }), [root, reload]);

  // 저장하지 않은 내용으로 점검 다시 (0.5초 쉬면)
  const dirtyKey = Object.values(buffers).filter((b) => b.content !== b.saved).map((b) => b.path + ':' + quickHash(b.content)).join('|');
  useEffect(() => {
    const dirty = Object.values(bufRef.current).filter((b) => b.content !== b.saved);
    if (!dirty.length) { setLive(undefined); return; }
    const t = setTimeout(async () => {
      try {
        const overrides = Object.fromEntries(dirty.map((b) => [b.path, b.content]));
        const s = await api<ProjectData>('POST', '/api/check', { root, overrides });
        setLive({ diagnostics: s.diagnostics });
      } catch { /* 무시 */ }
    }, 500);
    return () => clearTimeout(t);
  }, [dirtyKey, root]);

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (Object.values(bufRef.current).some((b) => b.content !== b.saved)) { e.preventDefault(); } };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  const savingRef = useRef(new Set<string>());
  const save = useCallback(async (path: string, force = false) => {
    const b = bufRef.current[path];
    if (!b || savingRef.current.has(path)) return; // 앞 저장이 끝나기 전 Ctrl+S 는 무시
    savingRef.current.add(path);
    const sent = b.content;
    try {
      const r = await api<{ hash: string }>('PUT', '/api/file', { root, path, content: sent.replace(/\n/gu, b.eol), hash: b.hash, force });
      const next = { ...bufRef.current[path]!, saved: sent, hash: r.hash };
      bufRef.current = { ...bufRef.current, [path]: next };
      setBuffers((m) => ({ ...m, [path]: { ...m[path]!, saved: sent, hash: r.hash } }));
      setNotice({ kind: 'ok', text: `${path} 저장함` });
      reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setNotice({ kind: 'conflict', path, text: `${path}: ${e.message}`, theirs: e.detail });
      } else setNotice({ kind: 'error', text: (e as Error).message });
    } finally {
      savingRef.current.delete(path);
    }
  }, [root, reload]);

  const takeTheirs = (path: string, theirs: { content: string; hash: string }) => {
    setBuffers((m) => ({ ...m, [path]: toBuffer(path, theirs.content, theirs.hash) }));
    setNotice(undefined);
  };

  const showDiff = useCallback(async (from?: string) => {
    try {
      setDiff(await api<DiffResult>('GET', `/api/diff?${q({ root, from })}`));
      setDiffFrom(from); setMain('비교');
    } catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  }, [root]);

  const saveVersion = async (label: string, asBaseline: boolean) => {
    if (Object.values(bufRef.current).some((b) => b.content !== b.saved)) {
      setNotice({ kind: 'error', text: '저장하지 않은 파일이 있습니다. 먼저 저장하세요(Ctrl+S).' });
      return;
    }
    try {
      const v = await api<{ id: string }>('POST', '/api/versions', { root, label });
      if (asBaseline) await api('POST', '/api/baseline', { root, id: v.id });
      setNotice({ kind: 'ok', text: `판 저장: ${v.id}${asBaseline ? ' (기준판)' : ''}` });
      await reload();
      if (main === '비교') showDiff();
    } catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  };

  const createFile = async (kind: '대사' | '인물', name: string) => {
    if (!data || !name.trim()) return;
    const n = name.trim();
    const dir = kind === '대사' ? data.config.대사[0] ?? '.' : data.config.인물;
    if (!dir) { setNotice({ kind: 'error', text: 'story-studio.json 에 "인물" 폴더가 없습니다.' }); return; }
    // 노드 제목은 숫자로 시작할 수 없다(Yarn 문법)
    const title = n.replace(/[^\p{L}\p{N}_]/gu, '_').replace(/^(\p{N})/u, '_$1');
    const path = joinPath(dir, `${n}.${kind === '대사' ? 'yarn' : 'md'}`);
    const content = kind === '대사'
      ? `title: ${title}\n---\n\n===\n`
      : `---\n이름: ${n}\n별칭: []\n금지: []\n금지정규식: []\n설명: \n---\n\n`;
    try {
      await api('PUT', '/api/file', { root, path, content });
      setNewName(undefined);
      await reload();
      if (kind === '인물') setCharacter(n);
      await open(path, kind === '대사' ? 3 : 1, '쓰기');
    } catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  };

  const buf = current ? buffers[current] : undefined;
  const diagnostics = live?.diagnostics ?? data?.diagnostics ?? [];
  const fileDiags = useMemo(() => diagnostics.filter((d) => d.file === current), [diagnostics, current]);
  const parsed = useMemo(() => (buf && buf.path.endsWith('.yarn') ? parseYarn(buf.content, buf.path) : undefined), [buf?.content, buf?.path]);
  const counts = { error: 0, warning: 0, info: 0 };
  for (const d of diagnostics) counts[d.severity]++;

  if (!data) return <div className="pad">{notice ? <div className="notice error">{notice.text} <button onClick={onClose}>프로젝트 목록</button></div> : '불러오는 중…'}</div>;

  const dirtyPaths = new Set(Object.values(buffers).filter((b) => b.content !== b.saved).map((b) => b.path));
  const jumpToNode = (title: string) => {
    const n = data.nodes.find((x) => x.title === title);
    if (!n) return;
    if (n.file === current && main === '읽기') document.getElementById(`read-${title}`)?.scrollIntoView({ behavior: 'smooth' });
    else open(n.file, n.line);
  };
  const charInfo = character ? data.characters.find((c) => c.이름 === character) : undefined;

  return (
    <div className="app">
      <header>
        <button className="ghost" onClick={onClose} title="프로젝트 목록">☰</button>
        <b className="title">{data.config.이름}</b>
        <span className="muted small">{root}</span>
        <span className="grow" />
        <span className={`count ${counts.error ? 'error' : ''}`}>오류 {counts.error}</span>
        <span className={`count ${counts.warning ? 'warning' : ''}`}>경고 {counts.warning}</span>
        <span className="count">참고 {counts.info}</span>
        <button className="ghost" onClick={() => open('story-studio.json', 1, '쓰기')}>설정</button>
      </header>

      {notice && (
        <div className={`notice ${notice.kind}`}>
          {notice.text}
          {notice.kind === 'conflict' && notice.path && notice.theirs && <>
            <button onClick={() => save(notice.path!, true)}>내 것으로 덮어쓰기</button>
            <button onClick={() => takeTheirs(notice.path!, notice.theirs!)}>바깥 것 불러오기(내 편집 버림)</button>
          </>}
          {notice.kind === 'external' && notice.path && notice.theirs && <>
            <button onClick={() => takeTheirs(notice.path!, notice.theirs!)}>바깥 것 불러오기(내 편집 버림)</button>
            <button onClick={() => setNotice(undefined)}>내 편집 유지(저장 때 다시 묻기)</button>
          </>}
          <button className="ghost" onClick={() => setNotice(undefined)}>✕</button>
        </div>
      )}

      <div className="body">
        <aside className="side">
          <div className="tabs">
            {(['대사', '인물', '판'] as Side[]).map((s) => <button key={s} className={side === s ? 'on' : ''} onClick={() => setSide(s)}>{s}</button>)}
          </div>

          {side === '대사' && <div className="list">
            {data.files.map((f) => (
              <div key={f.path} className="file">
                <div className={`file-name ${current === f.path ? 'on' : ''}`} onClick={() => open(f.path, 1)}>
                  {dirtyPaths.has(f.path) && <span className="dot">●</span>}{f.path}
                </div>
                {f.nodes.map((t) => {
                  const n = data.nodes.find((x) => x.title === t && x.file === f.path);
                  const bad = diagnostics.filter((d) => d.node === t && d.severity !== 'info').length;
                  return <div key={t} className="node-name" onClick={() => n && open(f.path, n.line)}>{t}{bad > 0 && <span className="badge">{bad}</span>}</div>;
                })}
              </div>
            ))}
            {newName?.kind === '대사'
              ? <NewInput placeholder="파일 이름 (예: 2장)" onDone={(v) => createFile('대사', v)} onCancel={() => setNewName(undefined)} />
              : <button className="add-btn" onClick={() => setNewName({ kind: '대사', value: '' })}>+ 새 대사 파일</button>}
          </div>}

          {side === '인물' && <div className="list">
            {data.characters.map((c) => (
              <div key={c.이름} className={`file-name ${character === c.이름 ? 'on' : ''}`} onClick={() => { setCharacter(c.이름); open(c.file, 1, '쓰기'); }}>
                <span style={{ color: speakerColor(c.이름) }}>■</span> {c.이름} <span className="muted small">대사 {c.lineCount}</span>
              </div>
            ))}
            {!data.config.인물 && <p className="muted small">story-studio.json 에 "인물" 폴더를 적으면 인물 카드를 씁니다.</p>}
            {data.config.인물 && (newName?.kind === '인물'
              ? <NewInput key={newName.value} initial={newName.value} placeholder="인물 이름" onDone={(v) => createFile('인물', v)} onCancel={() => setNewName(undefined)} />
              : <button className="add-btn" onClick={() => setNewName({ kind: '인물', value: '' })}>+ 새 인물</button>)}
            <UnknownSpeakers data={data} onPick={(name) => setNewName({ kind: '인물', value: name })} />
          </div>}

          {side === '판' && <Versions data={data} onSave={saveVersion} onDiff={showDiff}
            onBaseline={async (id) => { await api('POST', '/api/baseline', { root, id }); await reload(); }} />}
        </aside>

        <main>
          <div className="tabs main-tabs">
            {(['쓰기', '읽기', '흐름도', '비교', '플레이'] as Main[]).map((m) => (
              <button key={m} className={main === m ? 'on' : ''} onClick={() => (m === '비교' ? showDiff(diffFrom) : setMain(m))}>{m}</button>
            ))}
            <span className="grow" />
            {buf && (main === '쓰기' || main === '읽기') && <>
              <span className="muted small">{buf.path}{dirtyPaths.has(buf.path) ? ' · 저장 안 됨' : ''}</span>
              <button disabled={!dirtyPaths.has(buf.path)} onClick={() => save(buf.path)}>저장 (Ctrl+S)</button>
            </>}
          </div>

          {main === '쓰기' && (buf
            ? <div className="split">
                <Editor docKey={buf.path} value={buf.content} kind={buf.path.endsWith('.yarn') ? 'yarn' : 'text'} diagnostics={fileDiags}
                  onChange={(v) => setBuffers((m) => ({ ...m, [buf.path]: { ...m[buf.path]!, content: v } }))}
                  onSave={() => save(buf.path)} jump={jump} />
                {charInfo && buf.path === charInfo.file && <CharacterLines data={data} name={charInfo.이름} onOpen={(f, l) => open(f, l, '쓰기')} />}
              </div>
            : <p className="muted pad">왼쪽에서 파일이나 노드를 고르세요.</p>)}
          {main === '읽기' && (parsed
            ? <ReadView file={parsed} diagnostics={fileDiags} onLine={(l) => open(parsed.path, l, '쓰기')} onJump={jumpToNode} />
            : <p className="muted pad">대사 파일(.yarn)을 고르세요.</p>)}
          {main === '흐름도' && <Graph data={{ ...data, diagnostics }} onOpen={(f, l) => open(f, l, '쓰기')} />}
          {main === '비교' && (diff
            ? <DiffView diff={diff} onOpen={(f, l) => open(f, l, '쓰기')} />
            : <p className="muted pad">저장한 판이 없습니다. 왼쪽 '판' 에서 판을 저장하세요.</p>)}
          {/* 늘 붙여 두어 다른 탭에 다녀와도 플레이 기록이 남는다(안 보일 때는 아무것도 그리지 않음) */}
          <Play root={root} data={data} buffers={buffers} current={current} active={main === '플레이'} onOpen={(f, l) => open(f, l, '쓰기')} />
        </main>

        <aside className="checks">
          <div className="tabs">
            {(['all', 'error', 'warning'] as const).map((f) => <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'all' ? '점검 전체' : SEVERITY[f]}</button>)}
          </div>
          <div className="list">
            {diagnostics.filter((d) => filter === 'all' || d.severity === filter).map((d, i) => (
              <div key={i} className={`diag ${d.severity}`} onClick={() => open(d.file, d.line, '쓰기')}>
                <div className="where">{SEVERITY[d.severity]} · {d.file}:{d.line}{d.node ? ` · ${d.node}` : ''}</div>
                <div>{d.message}</div>
              </div>
            ))}
            {diagnostics.length === 0 && <p className="muted pad">걸린 것이 없습니다.</p>}
            {live && <p className="muted small pad">저장하지 않은 편집 기준</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}

function NewInput({ placeholder, onDone, onCancel, initial = '' }: { placeholder: string; onDone: (v: string) => void; onCancel: () => void; initial?: string }) {
  const [v, setV] = useState(initial);
  return (
    <div className="row new-input">
      <input autoFocus value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') onDone(v); if (e.key === 'Escape') onCancel(); }} />
      <button onClick={() => onDone(v)}>만들기</button>
    </div>
  );
}

/** 대사에는 나오는데 카드가 없는 화자 */
function UnknownSpeakers({ data, onPick }: { data: ProjectData; onPick: (name: string) => void }) {
  if (!data.config.인물) return null;
  const known = new Set(data.characters.flatMap((c) => [c.이름, ...c.별칭]));
  const counts = new Map<string, number>();
  for (const l of data.lines) if (l.speaker && !known.has(l.speaker) && !l.speaker.includes('{')) counts.set(l.speaker, (counts.get(l.speaker) ?? 0) + 1);
  if (!counts.size) return null;
  return (
    <div className="unknown">
      <div className="muted small">카드 없는 화자</div>
      {[...counts].map(([n, c]) => <div key={n} className="node-name" onClick={() => onPick(n)}>{n} <span className="muted small">대사 {c} · 눌러서 카드 만들기</span></div>)}
    </div>
  );
}

/** 인물 카드 옆: 그 인물의 대사 모아 보기(말투 맞추기용) */
function CharacterLines({ data, name, onOpen }: { data: ProjectData; name: string; onOpen: (file: string, line: number) => void }) {
  const c = data.characters.find((x) => x.이름 === name);
  const names = new Set([name, ...(c?.별칭 ?? [])]);
  const lines = data.lines.filter((l) => l.speaker && names.has(l.speaker));
  return (
    <div className="char-lines">
      <h4 style={{ color: speakerColor(name) }}>{name}의 대사 {lines.length}줄</h4>
      {lines.map((l, i) => (
        <div key={i} className="r-line" onClick={() => onOpen(l.file, l.line)}>
          <span className="muted small">{l.node}</span> <span className="say">{l.kind !== 'line' ? '(선택) ' : ''}{l.text}</span>
        </div>
      ))}
      {lines.length === 0 && <p className="muted">아직 대사가 없습니다.</p>}
    </div>
  );
}

function Versions({ data, onSave, onDiff, onBaseline }: {
  data: ProjectData; onSave: (label: string, asBaseline: boolean) => void; onDiff: (from: string) => void; onBaseline: (id: string) => void;
}) {
  const [label, setLabel] = useState('');
  return (
    <div className="list">
      <div className="row new-input"><input value={label} placeholder="판 이름 (선택)" onChange={(e) => setLabel(e.target.value)} /></div>
      <div className="row">
        <button onClick={() => { onSave(label, false); setLabel(''); }}>판 저장</button>
        <button onClick={() => { onSave(label, true); setLabel(''); }} title="지금 원고를 새 판으로 저장하고 기준판으로 삼습니다">기준판 갱신</button>
      </div>
      <p className="muted small">판은 지우지 않습니다. '비교' 는 기준판(★) 대비 지금 원고입니다.</p>
      {[...data.versions].reverse().map((v) => (
        <div key={v.id} className="version">
          <div>{v.id === data.baseline ? '★ ' : ''}<b>{v.label || '(이름 없음)'}</b></div>
          <div className="muted small">{fmtDate(v.createdAt)} · 파일 {v.files.length}</div>
          <div className="row">
            <button className="small" onClick={() => onDiff(v.id)}>지금과 비교</button>
            {v.id !== data.baseline && <button className="small" onClick={() => onBaseline(v.id)}>기준판으로</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
