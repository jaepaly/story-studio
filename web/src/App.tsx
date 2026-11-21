import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FoundProject } from '../../src/discover';
import { api, ApiError, q, watchProject, type DiffResult, type FileData, type ProjectData } from './api';
import { parseYarn } from '../../src/yarn/parse';
import { onlyPositionsChanged } from '../../src/yarn/structure';
import type { Diagnostic } from '../../src/yarn/ast';
import { Editor } from './Editor';
import { ReadView } from './ReadView';
import { Graph } from './Graph';
import { DiffView } from './DiffView';
import { QuickOpen, buildQuickItems } from './QuickOpen';
import { Icon, type IconName } from './icons';
import { THEME_LABEL, usePersistent, useCursor, useTheme } from './prefs';
import { Play } from './Play';
import { fmtDate, speakerColor } from './util';
import { useNotesUi, NotesPanel, RightTabs, NoteHereButton } from './notes';
import { ExportButton, ExportDialog } from './ExportDialog';
// 쓰기 도움: 자동 완성용 프로젝트 정보, 노드 이름 바꾸기
import { useAssistContext } from './assist/context';
import { NodeMenu, RenameDialog, RenameNodeButton, type RenamedFile } from './assist/Rename';
// AI 연결: 메모 탭 위 AI 막대, 메모 카드 안 후보, 줄 끝 '후보' 표시
import { useAi } from './ai/useAi';
import { AiBar } from './ai/AiBar';
import { aiEditorExtension, type AiLineMark } from './ai/editorAi';
// 쓰기 탭: 블록 편집기 + Yarn 원고 (blocks/)
import { WritePane, WriteModeSwitch, type WriteMode } from './blocks/WritePane';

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
interface Notice { kind: 'conflict' | 'external' | 'error' | 'ok'; text: string; path?: string; theirs?: { content: string; hash: string }; id?: number }

/** 가운데 화면 탭. 새 탭은 여기에 한 줄 더하면 단축키(Alt+숫자)까지 붙는다. */
const MAIN_TABS: { id: Main; icon: IconName; hint: string }[] = [
  { id: '쓰기', icon: 'pen', hint: '대사·인물 카드 편집' },
  { id: '읽기', icon: 'book', hint: '대본처럼 읽기' },
  { id: '흐름도', icon: 'graph', hint: '노드 연결 보기' },
  { id: '비교', icon: 'diff', hint: '기준판 대비 바뀐 줄' },
  { id: '플레이', icon: 'play', hint: '선택지를 골라 가며 대사 돌려 보기' },
];
const SIDE_TABS: { id: Side; icon: IconName }[] = [
  { id: '대사', icon: 'file' }, { id: '인물', icon: 'user' }, { id: '판', icon: 'layers' },
];

const SEVERITY = { error: '오류', warning: '경고', info: '참고' } as const;
const SEVERITY_ICON = { error: 'error', warning: 'alert', info: 'info' } as const;

export function App() {
  const [root, setRoot] = useState(() => new URLSearchParams(location.search).get('root') ?? '');
  if (!root) return <ProjectPicker onOpen={(r) => { history.replaceState(null, '', `?${q({ root: r })}`); setRoot(r); }} />;
  return <Workspace key={root} root={root} onClose={() => { history.replaceState(null, '', '/'); setRoot(''); }} />;
}

function ThemeButton() {
  const { pref, cycle } = useTheme();
  const icon: IconName = pref === 'system' ? 'monitor' : pref === 'light' ? 'sun' : 'moon';
  return (
    <button className="icon-btn" onClick={cycle} title={`화면: ${THEME_LABEL[pref]} (누르면 바꿈)`} aria-label="화면 밝기 바꾸기">
      <Icon name={icon} />
    </button>
  );
}

function EmptyState({ icon, title, children, action }: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon"><Icon name={icon} size={26} /></div>
      <div className="empty-title">{title}</div>
      {children && <div className="empty-hint">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

// ---------------- 프로젝트 고르기 ----------------
function ProjectPicker({ onOpen }: { onOpen: (root: string) => void }) {
  const [recent, setRecent] = useState<{ root: string; 이름: string }[]>();
  const [path, setPath] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newName, setNewName] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { document.title = 'Story Studio'; }, []);
  useEffect(() => { api<{ root: string; 이름: string }[]>('GET', '/api/recent').then(setRecent).catch(() => setRecent([])); }, []);
  const open = async (r: string) => {
    try { setErr(''); const o = await api<{ root: string }>('POST', '/api/open', { root: r.trim() }); onOpen(o.root); } catch (e) { setErr((e as Error).message); }
  };
  const create = async () => {
    try { setErr(''); const o = await api<{ root: string }>('POST', '/api/init', { root: newPath.trim(), 이름: newName.trim() }); onOpen(o.root); } catch (e) { setErr((e as Error).message); }
  };

  // 이 PC에서 찾은 프로젝트 (story-studio.json 이 있는 폴더)
  const [found, setFound] = useState<FoundProject[]>();
  const [picked, setPicked] = useState<{ dir: string; inside: FoundProject[] }>();
  const [picking, setPicking] = useState(false);
  const discover = useCallback((fresh = false) => {
    setFound(undefined);
    api<FoundProject[]>('GET', `/api/discover${fresh ? '?fresh=1' : ''}`).then(setFound).catch(() => setFound([]));
  }, []);
  useEffect(() => { discover(); }, [discover]);

  /** Windows 폴더 고르기 창 → 프로젝트면 열고, 아니면 그 안에서 찾아 보이거나 새로 만들기를 권한다 */
  const pickAndOpen = async () => {
    setErr(''); setPicked(undefined); setPicking(true);
    try {
      const r = await api<{ path: string | null }>('POST', '/api/pick-folder', { title: '열 프로젝트 폴더를 고르세요 (story-studio.json 이 있는 폴더, 또는 그 위 폴더)' });
      if (!r.path) return;
      const inside = await api<FoundProject[]>('GET', `/api/discover?${q({ under: r.path })}`);
      const exact = inside.find((p) => p.root.toLowerCase() === r.path!.toLowerCase());
      if (exact) return open(exact.root);
      if (inside.length === 1) return open(inside[0]!.root);
      setPicked({ dir: r.path, inside });
    } catch (e) { setErr((e as Error).message); } finally { setPicking(false); }
  };
  const pickForNew = async () => {
    setErr('');
    try {
      const r = await api<{ path: string | null }>('POST', '/api/pick-folder', { title: '새 프로젝트를 만들 폴더를 고르세요 (새 폴더 만들기 단추도 있습니다)' });
      if (r.path) { setNewPath(r.path); if (!newName.trim()) setNewName(r.path.split(/[\\/]/u).filter(Boolean).pop() ?? ''); }
    } catch (e) { setErr((e as Error).message); }
  };
  const recentRoots = new Set((recent ?? []).map((r) => r.root.toLowerCase()));
  const suggestions = (found ?? []).filter((p) => !recentRoots.has(p.root.toLowerCase()));
  return (
    <div className="landing">
      <div className="landing-top">
        <span className="brand"><span className="brand-mark"><Icon name="logo" size={18} /></span>Story Studio</span>
        <ThemeButton />
      </div>
      <section className="hero">
        <h1>오늘 쓸 이야기를 고르세요</h1>
        <p>게임 대사(Yarn Spinner)와 인물 설정 카드를 한곳에서 쓰고, 대본처럼 읽고, 흐름도로 갈래를 확인합니다.</p>
        <div className="hero-feats">
          {MAIN_TABS.map((t) => <span key={t.id}><Icon name={t.icon} size={14} />{t.id}</span>)}
        </div>
      </section>

      {err && <div className="banner error landing-err"><Icon name="error" />{err}</div>}

      <div className="landing-grid">
        <section className="card">
          <h2>최근 프로젝트</h2>
          {recent === undefined && <div className="skeleton" />}
          {recent?.length === 0 && <p className="card-empty">아직 연 프로젝트가 없습니다. 오른쪽에서 폴더를 열거나 새로 만들어 보세요.</p>}
          <ul className="recent">
            {recent?.map((r) => (
              <li key={r.root}>
                <button onClick={() => open(r.root)} title={r.root}>
                  <span className="recent-icon"><Icon name="folder" /></span>
                  <span className="recent-text"><b>{r.이름}</b><span>{r.root}</span></span>
                  <Icon name="arrowRight" className="recent-go" />
                </button>
              </li>
            ))}
          </ul>

          <div className="found-head">
            <h2>이 PC에서 찾은 프로젝트</h2>
            <button className="ghost small" onClick={() => discover(true)} disabled={found === undefined} title="드라이브와 사용자 폴더를 다시 훑습니다">
              <Icon name="search" size={13} />{found === undefined ? '찾는 중…' : '다시 찾기'}
            </button>
          </div>
          {found === undefined && <><div className="skeleton" /><p className="card-hint">story-studio.json 이 있는 폴더를 찾고 있습니다. 몇 초 걸립니다.</p></>}
          {found && suggestions.length === 0 && (
            <p className="card-empty">{found.length ? '찾은 프로젝트는 모두 위 최근 목록에 있습니다.' : '찾은 프로젝트가 없습니다. 오른쪽 \'폴더 고르기\' 나 \'새 프로젝트\' 를 써 보세요.'}</p>
          )}
          <ul className="recent">
            {suggestions.map((r) => (
              <li key={r.root}>
                <button onClick={() => open(r.root)} title={r.root}>
                  <span className="recent-icon"><Icon name="folder" /></span>
                  <span className="recent-text"><b>{r.이름}{r.견본 && <span className="tag-sample">견본</span>}</b><span>{r.root}</span></span>
                  <Icon name="arrowRight" className="recent-go" />
                </button>
              </li>
            ))}
          </ul>
        </section>

        <div className="landing-col">
          <section className="card">
            <h2>폴더 열기</h2>
            <p className="card-hint">탐색기 창에서 프로젝트 폴더를 고르면 됩니다. 그 위 폴더를 골라도 안에서 찾아 줍니다.</p>
            <button className="primary block" onClick={pickAndOpen} disabled={picking}>
              <Icon name="folder" />{picking ? '탐색기 창에서 고르는 중…' : '폴더 고르기…'}
            </button>
            {picking && <p className="card-hint">창이 안 보이면 작업 표시줄에서 찾아 보세요.</p>}
            {picked && (
              <div className="picked">
                {picked.inside.length > 1 ? <>
                  <p className="card-hint"><b>{picked.dir}</b> 안에서 프로젝트 {picked.inside.length}개를 찾았습니다.</p>
                  <ul className="recent">
                    {picked.inside.map((r) => (
                      <li key={r.root}><button onClick={() => open(r.root)} title={r.root}>
                        <span className="recent-icon"><Icon name="folder" /></span>
                        <span className="recent-text"><b>{r.이름}</b><span>{r.root}</span></span>
                        <Icon name="arrowRight" className="recent-go" />
                      </button></li>
                    ))}
                  </ul>
                </> : <>
                  <p className="card-hint"><b>{picked.dir}</b> 에는 프로젝트가 없습니다. 이 폴더를 새 프로젝트로 만들까요?</p>
                  <button className="block" onClick={() => { setNewPath(picked.dir); setNewName(picked.dir.split(/[\\/]/u).filter(Boolean).pop() ?? ''); setPicked(undefined); }}>
                    <Icon name="folderPlus" />아래 '새 프로젝트' 에 채우기
                  </button>
                </>}
              </div>
            )}
            <details className="manual-path">
              <summary>경로를 직접 붙여 넣기</summary>
              <div className="field-row">
                <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\Game2" onKeyDown={(e) => e.key === 'Enter' && open(path)} />
                <button onClick={() => open(path)} disabled={!path.trim()}>열기</button>
              </div>
            </details>
          </section>
          <section className="card">
            <h2>새 프로젝트</h2>
            <p className="card-hint">폴더 안에 <code>story-studio.json</code>, <code>대사/</code>, <code>인물/</code> 을 만듭니다. 이미 있는 파일은 건드리지 않습니다.</p>
            <label className="field"><span>폴더 경로</span>
              <span className="field-row">
                <input value={newPath} onChange={(e) => setNewPath(e.target.value)} placeholder="C:\Game3" />
                <button onClick={pickForNew} title="탐색기 창에서 폴더 고르기">고르기…</button>
              </span>
            </label>
            <label className="field"><span>프로젝트 이름</span><input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="예: Game3 프롤로그"
              onKeyDown={(e) => e.key === 'Enter' && create()} /></label>
            <button className="primary block" onClick={create} disabled={!newPath.trim()}><Icon name="folderPlus" />만들기</button>
          </section>
        </div>
      </div>
      <footer className="landing-foot">이 화면은 이 PC(127.0.0.1)에서만 열립니다 · 원고는 모두 프로젝트 폴더 안의 파일입니다</footer>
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
  const [notice, setNoticeRaw] = useState<Notice>();
  const [diff, setDiff] = useState<DiffResult>();
  const [diffFrom, setDiffFrom] = useState<string>();
  const [character, setCharacter] = useState<string>();
  const [newName, setNewName] = useState<{ kind: '대사' | '인물'; value: string }>();
  const [filter, setFilter] = useState<'all' | 'error' | 'warning'>('all');
  const [query, setQuery] = useState('');
  const [activeNode, setActiveNode] = useState<string>();
  const [quick, setQuick] = useState(false);
  const [exporting, setExporting] = useState(false); // 내보내기 창
  const [sideOpen, setSideOpen] = usePersistent('ss.sideOpen', true);
  const [checksOpen, setChecksOpen] = usePersistent('ss.checksOpen', true);
  const [sideW, setSideW] = usePersistent('ss.sideW', 260);
  const [checksW, setChecksW] = usePersistent('ss.checksW', 310);
  const [writeMode, setWriteMode] = usePersistent<WriteMode>('ss.writeMode', '나란히');
  const { theme } = useTheme();
  const bufRef = useRef(buffers);
  bufRef.current = buffers;
  const filterRef = useRef<HTMLInputElement>(null);

  // 성공 알림은 잠깐 보였다가 사라지고, 오류·충돌은 직접 닫을 때까지 남는다
  const setNotice = useCallback((n: Notice | undefined) => setNoticeRaw(n && { ...n, id: Date.now() }), []);
  useEffect(() => {
    if (notice?.kind !== 'ok') return;
    const t = setTimeout(() => setNoticeRaw((cur) => (cur?.id === notice.id ? undefined : cur)), 3200);
    return () => clearTimeout(t);
  }, [notice]);

  const reload = useCallback(async () => {
    try {
      setData(await api<ProjectData>('GET', `/api/project?${q({ root })}`));
      // 저장 안 한 편집이 있으면 그 기준 점검을 남겨 둔다
      if (!Object.values(bufRef.current).some((b) => b.content !== b.saved)) setLive(undefined);
    }
    catch (e) { setNotice({ kind: 'error', text: (e as Error).message }); }
  }, [root, setNotice]);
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
  }, [loadFile, setNotice]);

  // ---- 흐름도에서 고치기 (Graph.tsx): 디스크가 아니라 버퍼를 고쳐 쓰기 화면처럼 '저장 안 됨'으로 둔다. 안 열린 파일은 불러와 올린다 ----
  const editFile = useCallback(async (path: string, change: (text: string) => string) => {
    const loaded = await loadFile(path);
    const b = bufRef.current[path] ?? loaded;
    const after = change(b.content);
    if (after !== b.content) {
      bufRef.current = { ...bufRef.current, [path]: { ...b, content: after } };
      setBuffers((m) => ({ ...m, [path]: { ...(m[path] ?? b), content: after } }));
    }
    return { before: b.content, after };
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
  }), [root, reload, setNotice]);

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
  const [saving, setSaving] = useState(false);
  const save = useCallback(async (path: string, force = false) => {
    const b = bufRef.current[path];
    if (!b || savingRef.current.has(path)) return; // 앞 저장이 끝나기 전 Ctrl+S 는 무시
    savingRef.current.add(path);
    setSaving(true);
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
      setSaving(savingRef.current.size > 0);
    }
  }, [root, reload, setNotice]);

  const takeTheirs = (path: string, theirs: { content: string; hash: string }) => {
    setBuffers((m) => ({ ...m, [path]: toBuffer(path, theirs.content, theirs.hash) }));
    setNotice(undefined);
  };

  const showDiff = useCallback(async (from?: string) => {
    try {
      setDiff(await api<DiffResult>('GET', `/api/diff?${q({ root, from })}`));
      setDiffFrom(from); setMain('비교');
    } catch (e) {
      // 저장한 판이 없을 때도 비교 화면으로 가서 안내를 보인다
      setDiff(undefined); setMain('비교');
      if (!(e instanceof ApiError && e.status === 404)) setNotice({ kind: 'error', text: (e as Error).message });
    }
  }, [root, setNotice]);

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

  // ---- 줄 메모 (notes/) ----
  const [rightTab, setRightTab] = usePersistent<'점검' | '메모'>('ss.rightTab', '점검');
  const notesUi = useNotesUi({ root, buffers, current, main, notify: setNotice, open,
    showPanel: () => { setChecksOpen(true); setRightTab('메모'); } });

  // ---- AI 연결 (ai/) ----
  const ai = useAi({ root, notes: notesUi.state.notes, notify: setNotice });
  const focusNoteRef = useRef((_id: string) => {});
  focusNoteRef.current = (id: string) => {
    setChecksOpen(true); setRightTab('메모');
    // 같은 카드를 다시 눌러도 스크롤·포커스가 다시 되게 한 번 비운다
    notesUi.state.setFocusId(undefined);
    requestAnimationFrame(() => notesUi.state.setFocusId(id));
  };
  const aiMarks: AiLineMark[] = useMemo(() => {
    const out: AiLineMark[] = [];
    for (const [id, s] of ai.suggestions) {
      const n = notesUi.state.notes.find((x) => x.id === id);
      if (n && n.file === current && !n.resolved.missingFile) out.push({ line: n.resolved.line, noteId: id, count: s.candidates.length });
    }
    return out;
  }, [ai.suggestions, notesUi.state.notes, current]);
  const aiKey = aiMarks.map((m) => `${m.line}:${m.noteId}:${m.count}`).join('|');
  const editorExtra = useMemo(() => [notesUi.editorExtra, aiEditorExtension(aiMarks, (id) => focusNoteRef.current(id))],
    [notesUi.editorExtra, aiKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const readNotes = useMemo(() => ({ ...notesUi.readNotes, ai: new Map(aiMarks.map((m) => [m.line, m])) }),
    [notesUi.readNotes, aiKey]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const quickItems = useMemo(() => (data ? buildQuickItems(data) : []), [data]);
  // ---- 쓰기 도움 ----
  const assist = useAssistContext(root, data, buffers);
  const [renameFrom, setRenameFrom] = useState<string>();
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; title: string }>();
  /** 이름 바꾸기로 저장한 파일: 열린 버퍼도 저장된 새 글로 맞춘다 */
  const applyRenamed = useCallback((files: RenamedFile[], to: string) => {
    const next = { ...bufRef.current };
    for (const f of files) if (next[f.path]) next[f.path] = { ...next[f.path]!, content: f.content, saved: f.content, hash: f.hash };
    bufRef.current = next;
    setBuffers(next);
    setActiveNode((a) => (a === renameFrom ? to : a));
    setNotice({ kind: 'ok', text: `노드 이름을 ${to} 로 바꾸고 파일 ${files.length}개를 저장했습니다.` });
    reload();
  }, [renameFrom, reload, setNotice]);
  const counts = { error: 0, warning: 0, info: 0 };
  for (const d of diagnostics) counts[d.severity]++;
  const dirtyPaths = new Set(Object.values(buffers).filter((b) => b.content !== b.saved).map((b) => b.path));

  // 탭 제목에도 저장 안 한 표시
  useEffect(() => {
    if (data) document.title = `${dirtyPaths.size ? '● ' : ''}${data.config.이름} — Story Studio`;
  }, [data, dirtyPaths.size]);

  // 단축키: Ctrl+P 빠르게 찾기, Ctrl+B 왼쪽 패널, Ctrl+J 점검 패널, Alt+숫자 가운데 탭
  const switchMain = useCallback((m: Main) => (m === '비교' ? showDiff(diffFrom) : setMain(m)), [showDiff, diffFrom]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && k === 'p') { e.preventDefault(); e.stopPropagation(); setQuick(true); }
      else if (mod && !e.shiftKey && !e.altKey && k === 'b') { e.preventDefault(); e.stopPropagation(); setSideOpen((o) => !o); }
      else if (mod && !e.shiftKey && !e.altKey && k === 'j') { e.preventDefault(); e.stopPropagation(); setChecksOpen((o) => !o); }
      // e.key 는 한글 입력기·자판에 따라 숫자가 아닐 수 있어 자판 위치(e.code)로 본다
      else if (e.altKey && !mod && /^(Digit|Numpad)[1-9]$/u.test(e.code)) {
        const t = MAIN_TABS[Number(e.code.slice(-1)) - 1];
        if (t) { e.preventDefault(); switchMain(t.id); }
      }
    };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [setSideOpen, setChecksOpen, switchMain]);

  if (!data) {
    return (
      <div className="loading">
        {notice
          ? <div className="banner error"><Icon name="error" />{notice.text}<button onClick={onClose}>프로젝트 목록</button></div>
          : <><span className="spinner" />프로젝트를 불러오는 중…</>}
      </div>
    );
  }

  const jumpToNode = (title: string) => {
    const n = data.nodes.find((x) => x.title === title);
    if (!n) return;
    if (n.file === current && main === '읽기') document.getElementById(`read-${title}`)?.scrollIntoView({ behavior: 'smooth' });
    else open(n.file, n.line);
  };
  const charInfo = character ? data.characters.find((c) => c.이름 === character) : undefined;
  const starts = new Set(data.config.시작노드 ?? []);
  const ql = query.trim().toLowerCase();
  const match = (s: string) => !ql || s.toLowerCase().includes(ql);
  const shownDiags = diagnostics.filter((d) => filter === 'all' || d.severity === filter);
  const bannerNotice = notice && notice.kind !== 'ok' ? notice : undefined;
  const toast = notice?.kind === 'ok' ? notice : undefined;
  const isDirty = buf ? dirtyPaths.has(buf.path) : false;

  return (
    <div className="app">
      <header className="topbar">
        <button className="icon-btn" onClick={onClose} title="프로젝트 목록으로"><Icon name="logo" size={18} /></button>
        <div className="project">
          <b>{data.config.이름}</b>
          <span className="project-path" title={root}>{root}</span>
        </div>

        <nav className="main-tabs" aria-label="화면">
          {MAIN_TABS.map((t, i) => (
            <button key={t.id} className={main === t.id ? 'on' : ''} onClick={() => switchMain(t.id)} title={`${t.hint} (Alt+${i + 1})`}>
              <Icon name={t.icon} size={15} />{t.id}
            </button>
          ))}
        </nav>

        <div className="topbar-right">
          <button className="search-btn" onClick={() => setQuick(true)} title="노드·파일·인물로 바로 가기 (Ctrl+P)">
            <Icon name="search" size={14} /><span>빠르게 찾기</span><kbd>Ctrl P</kbd>
          </button>
          <button className={`icon-btn ${sideOpen ? 'on' : ''}`} onClick={() => setSideOpen((o) => !o)} title={`왼쪽 목록 ${sideOpen ? '접기' : '펼치기'} (Ctrl+B)`}><Icon name="sidebarLeft" /></button>
          <button className={`icon-btn ${checksOpen ? 'on' : ''}`} onClick={() => setChecksOpen((o) => !o)} title={`점검 패널 ${checksOpen ? '접기' : '펼치기'} (Ctrl+J)`}><Icon name="sidebarRight" /></button>
          <ExportButton onClick={() => setExporting(true)} />
          <ThemeButton />
          <button className="icon-btn" onClick={() => open('story-studio.json', 1, '쓰기')} title="프로젝트 설정(story-studio.json) 열기"><Icon name="gear" /></button>
        </div>
      </header>

      {bannerNotice && (
        <div className={`banner ${bannerNotice.kind}`} role="alert">
          <Icon name={bannerNotice.kind === 'external' ? 'alert' : 'error'} />
          <span className="banner-text">{bannerNotice.text}</span>
          {bannerNotice.kind === 'conflict' && bannerNotice.path && bannerNotice.theirs && <>
            <button onClick={() => save(bannerNotice.path!, true)}>내 것으로 덮어쓰기</button>
            <button onClick={() => takeTheirs(bannerNotice.path!, bannerNotice.theirs!)}>바깥 것 불러오기(내 편집 버림)</button>
          </>}
          {bannerNotice.kind === 'external' && bannerNotice.path && bannerNotice.theirs && <>
            <button onClick={() => takeTheirs(bannerNotice.path!, bannerNotice.theirs!)}>바깥 것 불러오기(내 편집 버림)</button>
            <button onClick={() => setNotice(undefined)}>내 편집 유지(저장 때 다시 묻기)</button>
          </>}
          <button className="icon-btn" onClick={() => setNotice(undefined)} title="닫기"><Icon name="x" /></button>
        </div>
      )}

      <div className="body">
        {sideOpen && <>
          <aside className="side panel" style={{ width: sideW }}>
            <div className="seg">
              {SIDE_TABS.map((s) => (
                <button key={s.id} className={side === s.id ? 'on' : ''} onClick={() => setSide(s.id)}>
                  <Icon name={s.icon} size={14} />{s.id}
                  {s.id === '인물' && <span className="seg-count">{data.characters.length}</span>}
                  {s.id === '판' && data.versions.length > 0 && <span className="seg-count">{data.versions.length}</span>}
                </button>
              ))}
            </div>

            {side !== '판' && (
              <div className="filter">
                <Icon name="search" size={14} />
                <input ref={filterRef} value={query} onChange={(e) => setQuery(e.target.value)}
                  placeholder={side === '대사' ? '노드 이름으로 거르기' : '인물 이름으로 거르기'}
                  onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
                {query && <button className="icon-btn tiny" onClick={() => setQuery('')} title="지우기"><Icon name="x" size={12} /></button>}
              </div>
            )}

            {side === '대사' && <div className="list">
              {data.files.map((f) => {
                const nodes = f.nodes.filter((t) => match(t));
                if (ql && !nodes.length && !match(f.path)) return null;
                return (
                  <div key={f.path} className="file">
                    <div className={`file-name ${current === f.path ? 'on' : ''}`} onClick={() => open(f.path, 1)} title={f.path}>
                      <Icon name="file" size={14} />
                      <span className="ellipsis">{f.path.split('/').pop()}</span>
                      {dirtyPaths.has(f.path) && <span className="dirty-dot" title="저장 안 됨" />}
                    </div>
                    {(ql ? nodes : f.nodes).map((t) => {
                      const n = data.nodes.find((x) => x.title === t && x.file === f.path);
                      const err = diagnostics.filter((d) => d.node === t && d.severity === 'error').length;
                      const warn = diagnostics.filter((d) => d.node === t && d.severity === 'warning').length;
                      return (
                        <div key={t} className={`node-name ${activeNode === t && current === f.path ? 'on' : ''}`} onClick={() => { if (n) { setActiveNode(t); open(f.path, n.line); } }} title={`${t} · ${n?.line ?? ''}줄 · 오른쪽 단추: 이름 바꾸기`}
                          onContextMenu={(e) => { e.preventDefault(); setNodeMenu({ x: e.clientX, y: e.clientY, title: t }); }}>
                          {starts.has(t) ? <Icon name="play" size={10} className="start-ic" /> : <span className="node-bullet" />}
                          <span className="ellipsis">{t}</span>
                          {err > 0 && <span className="badge error">{err}</span>}
                          {warn > 0 && <span className="badge warning">{warn}</span>}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
              {ql && !data.files.some((f) => match(f.path) || f.nodes.some(match)) && <p className="list-empty">'{query}' 가 든 노드가 없습니다.</p>}
              {data.files.length === 0 && <p className="list-empty">아직 대사 파일이 없습니다. 아래에서 하나 만들어 보세요.</p>}
              {newName?.kind === '대사'
                ? <NewInput placeholder="파일 이름 (예: 2장)" onDone={(v) => createFile('대사', v)} onCancel={() => setNewName(undefined)} />
                : <button className="add-btn" onClick={() => setNewName({ kind: '대사', value: '' })}><Icon name="plus" size={14} />새 대사 파일</button>}
            </div>}

            {side === '인물' && <div className="list">
              {data.characters.filter((c) => match(c.이름) || c.별칭.some(match)).map((c) => (
                <div key={c.이름} className={`char-item ${character === c.이름 ? 'on' : ''}`} onClick={() => { setCharacter(c.이름); open(c.file, 1, '쓰기'); }} title={c.설명 || c.이름}>
                  <span className="avatar" style={{ background: speakerColor(c.이름) }}>{c.이름.slice(0, 1)}</span>
                  <span className="char-text">
                    <span className="char-name">{c.이름}{dirtyPaths.has(c.file) && <span className="dirty-dot" title="저장 안 됨" />}</span>
                    {c.설명 && <span className="char-desc">{c.설명}</span>}
                  </span>
                  <span className="char-count" title="대사 수">{c.lineCount}</span>
                </div>
              ))}
              {!data.config.인물 && <p className="list-empty">story-studio.json 에 "인물" 폴더를 적으면 인물 카드를 쓸 수 있습니다.</p>}
              {data.config.인물 && data.characters.length === 0 && <p className="list-empty">아직 인물 카드가 없습니다. 말투 점검을 하려면 카드를 만들어 보세요.</p>}
              {data.config.인물 && (newName?.kind === '인물'
                ? <NewInput key={newName.value} initial={newName.value} placeholder="인물 이름" onDone={(v) => createFile('인물', v)} onCancel={() => setNewName(undefined)} />
                : <button className="add-btn" onClick={() => setNewName({ kind: '인물', value: '' })}><Icon name="plus" size={14} />새 인물</button>)}
              <UnknownSpeakers data={data} onPick={(name) => setNewName({ kind: '인물', value: name })} />
            </div>}

            {side === '판' && <Versions data={data} onSave={saveVersion} onDiff={showDiff}
              onBaseline={async (id) => { await api('POST', '/api/baseline', { root, id }); await reload(); }} />}
          </aside>
          <Resizer side="left" width={sideW} onResize={setSideW} />
        </>}

        <main className="center">
          {(main === '쓰기' || main === '읽기') && buf && (
            <div className="docbar">
              <Icon name="file" size={14} />
              <span className="doc-path" title={buf.path}>
                {buf.path.split('/').slice(0, -1).map((p) => <span key={p} className="crumb">{p}<i>/</i></span>)}
                <b>{buf.path.split('/').pop()}</b>
              </span>
              {isDirty
                ? <span className="save-state dirty"><span className="dirty-dot" />저장 안 됨{onlyPositionsChanged(buf.saved, buf.content) && <span className="muted" title="흐름도에서 노드를 옮겨 position: 머리글만 바뀌었습니다"> (노드 위치만)</span>}</span>
                : <span className="save-state"><Icon name="check" size={12} />저장됨</span>}
              {main === '쓰기' && buf.path.endsWith('.yarn') && <WriteModeSwitch mode={writeMode} setMode={setWriteMode} />}
              <span className="grow" />
              {main === '쓰기' && <NoteHereButton onAdd={notesUi.addAt} />}
              {main === '쓰기' && <RenameNodeButton parsed={parsed} onRename={setRenameFrom} />}
              {main === '쓰기' && <button className="ghost small" onClick={() => setMain('읽기')} disabled={!buf.path.endsWith('.yarn')} title="이 파일을 대본처럼 읽기 (Alt+2)"><Icon name="book" size={14} />읽기로</button>}
              {main === '읽기' && <button className="ghost small" onClick={() => setMain('쓰기')} title="쓰기 화면 (Alt+1)"><Icon name="pen" size={14} />쓰기로</button>}
              <button className={isDirty ? 'primary small' : 'small'} disabled={!isDirty || saving} onClick={() => save(buf.path)} title="저장 (Ctrl+S)">
                {saving ? '저장 중…' : '저장'}<kbd>Ctrl S</kbd>
              </button>
            </div>
          )}

          {main === '쓰기' && (buf
            ? <div className="split">
                {buf.path.endsWith('.yarn')
                  // 블록으로 쓰면 buffer 글의 그 줄만 바뀐다(저장 안 됨). 오른쪽은 그 글 그대로(Yarn 원고)
                  ? <WritePane key={buf.path} mode={writeMode} path={buf.path} source={buf.content} saved={buf.saved} diagnostics={fileDiags} assist={assist}
                      notes={readNotes} editorExtra={editorExtra} jump={jump}
                      onChange={(v) => setBuffers((m) => ({ ...m, [buf.path]: { ...m[buf.path]!, content: v } }))}
                      onSave={() => save(buf.path)} onRename={setRenameFrom} onOpenNode={jumpToNode} onAddNote={notesUi.addAt}
                      incoming={(t) => data.edges.filter((e) => e.to === t)} />
                  : <Editor docKey={buf.path} value={buf.content} kind="text" diagnostics={fileDiags}
                      onChange={(v) => setBuffers((m) => ({ ...m, [buf.path]: { ...m[buf.path]!, content: v } }))}
                      onSave={() => save(buf.path)} jump={jump} extra={editorExtra} assist={assist} />}
                {charInfo && buf.path === charInfo.file && <CharacterLines data={data} name={charInfo.이름} onOpen={(f, l) => open(f, l, '쓰기')} />}
              </div>
            : <EmptyState icon="pen" title="어디부터 쓸까요?"
                action={<button className="primary" onClick={() => setQuick(true)}><Icon name="search" size={14} />빠르게 찾기<kbd>Ctrl P</kbd></button>}>
                왼쪽 목록에서 노드나 인물을 누르거나, 이름 몇 글자로 바로 찾아 가세요.
              </EmptyState>)}
          {main === '읽기' && (parsed
            ? <ReadView file={parsed} diagnostics={fileDiags} onLine={(l) => open(parsed.path, l, '쓰기')} onJump={jumpToNode} notes={readNotes} />
            : <EmptyState icon="book" title={buf ? '읽기 화면은 대사 파일만 보여 줍니다' : '읽을 대사 파일을 고르세요'}>
                {buf ? `${buf.path} 는 .yarn 파일이 아닙니다. 왼쪽 '대사' 에서 파일을 고르세요.` : "왼쪽 '대사' 에서 파일이나 노드를 누르면 대본처럼 읽을 수 있습니다."}
              </EmptyState>)}
          {main === '흐름도' && (data.files.length
            ? <Graph root={root} data={{ ...data, diagnostics }} theme={theme} buffers={buffers} current={current} onEdit={editFile}
                onOpen={(f, l) => { setActiveNode(data.nodes.find((n) => n.file === f && n.line === l)?.title); open(f, l, '쓰기'); }} />
            : <EmptyState icon="graph" title="아직 대사 파일이 없습니다">왼쪽 '대사' 에서 새 대사 파일을 만들면, 여기서 빈 곳을 두 번 눌러 노드를 만들 수 있습니다.</EmptyState>)}
          {main === '비교' && (diff
            ? <DiffView diff={diff} onOpen={(f, l) => open(f, l, '쓰기')}
                fromLabel={diffFrom ? data.versions.find((v) => v.id === diffFrom)?.label || undefined : undefined}
                onBaseline={diffFrom && diffFrom !== data.baseline ? () => showDiff() : undefined} />
            : <EmptyState icon="layers" title="비교할 판이 없습니다"
                action={<button className="primary" onClick={() => { setSideOpen(true); setSide('판'); }}><Icon name="layers" size={14} />판 저장하러 가기</button>}>
                지금 원고를 판으로 저장해 두면, 그 뒤로 바뀐 줄을 노드마다 볼 수 있습니다.
              </EmptyState>)}
          {/* 늘 붙여 두어 다른 탭에 다녀와도 플레이 기록이 남는다(안 보일 때는 아무것도 그리지 않음) */}
          <Play root={root} data={data} buffers={buffers} current={current} active={main === '플레이'} onOpen={(f, l) => open(f, l, '쓰기')} />
        </main>

        {checksOpen && <>
          <Resizer side="right" width={checksW} onResize={setChecksW} />
          <aside className="checks panel" style={{ width: checksW }}>
            <div className="panel-head">
              <RightTabs value={rightTab} onChange={setRightTab} openCount={notesUi.state.counts.열림} />
              {rightTab === '점검' && live && <span className="live-pill" title="저장하지 않은 편집으로 다시 점검한 결과">편집 기준</span>}
              <span className="grow" />
              <button className="icon-btn tiny" onClick={() => setChecksOpen(false)} title="점검 패널 접기 (Ctrl+J)"><Icon name="x" size={13} /></button>
            </div>
            {rightTab === '메모' && <NotesPanel state={notesUi.state} current={current} onJump={notesUi.jump} onOpenFile={(f, l) => open(f, l, '쓰기')}
              ai={ai}
              aiBar={(visibleOpen) => <AiBar ai={ai} root={root} visibleOpen={visibleOpen} notes={notesUi.state.notes} dirtyPaths={[...dirtyPaths]}
                onShowDiff={(v) => showDiff(v)} onOpen={(f, l) => open(f, l, '쓰기')} onFocusNote={(id) => focusNoteRef.current(id)}
                onReverted={() => { if (main === '비교') showDiff(diffFrom); }} />} />}
            {rightTab === '점검' && <>
            <div className="seg sm">
              {(['all', 'error', 'warning'] as const).map((f) => (
                <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
                  {f === 'all' ? '전체' : SEVERITY[f]}
                  <span className={`seg-count ${f !== 'all' && counts[f] ? f : ''}`}>{f === 'all' ? diagnostics.length : counts[f]}</span>
                </button>
              ))}
            </div>
            <div className="list">
              {shownDiags.map((d, i) => (
                <div key={i} className={`diag ${d.severity}`} onClick={() => open(d.file, d.line, '쓰기')} title="눌러서 그 줄로 가기">
                  <Icon name={SEVERITY_ICON[d.severity]} size={14} className="diag-ic" />
                  <div className="diag-body">
                    <div className="diag-msg">{d.message}</div>
                    <div className="where">{d.node ? <b>{d.node}</b> : null}{d.file.split('/').pop()}:{d.line}</div>
                  </div>
                </div>
              ))}
              {diagnostics.length === 0 && (
                <div className="all-clear"><span className="ok-ring"><Icon name="check" size={18} /></span><b>걸린 것이 없습니다</b><span>쓰는 동안 0.5초마다 다시 점검합니다.</span></div>
              )}
              {diagnostics.length > 0 && shownDiags.length === 0 && <p className="list-empty">{SEVERITY[filter as 'error' | 'warning']}가 없습니다.</p>}
            </div>
            </>}
          </aside>
        </>}
      </div>

      <StatusBar
        file={main === '쓰기' || main === '읽기' ? buf?.path : undefined}
        showCursor={main === '쓰기' && !!buf}
        dirty={isDirty} dirtyCount={dirtyPaths.size} saving={saving}
        counts={counts} live={!!live}
        onCounts={(f) => { setFilter(f); setChecksOpen(true); setRightTab('점검'); }} />

      {toast && <div className="toast" key={toast.id}><Icon name="check" size={14} />{toast.text}</div>}

      {exporting && <ExportDialog root={root} data={data} current={current} activeNode={activeNode} onClose={() => setExporting(false)}
        overrides={Object.fromEntries(Object.values(buffers).filter((b) => b.content !== b.saved).map((b) => [b.path, b.content]))} />}
      {nodeMenu && <NodeMenu {...nodeMenu} onRename={() => setRenameFrom(nodeMenu.title)} onClose={() => setNodeMenu(undefined)} />}
      {renameFrom && <RenameDialog root={root} from={renameFrom} data={data} buffers={buffers}
        onClose={() => setRenameFrom(undefined)} onApplied={applyRenamed} />}

      {quick && <QuickOpen items={quickItems} onClose={() => setQuick(false)}
        onPick={(it) => { if (it.kind === 'character') setCharacter(it.label); if (it.kind === 'node') setActiveNode(it.label); open(it.file, it.line, it.kind === 'node' && main === '읽기' ? '읽기' : '쓰기'); }} />}
    </div>
  );
}

function StatusBar({ file, showCursor, dirty, dirtyCount, saving, counts, live, onCounts }: {
  file?: string; showCursor: boolean; dirty: boolean; dirtyCount: number; saving: boolean;
  counts: { error: number; warning: number; info: number }; live: boolean; onCounts: (f: 'all' | 'error' | 'warning') => void;
}) {
  const cursor = useCursor();
  return (
    <footer className="statusbar">
      {file ? <span className="sb-item" title={file}><Icon name="file" size={12} />{file}</span> : <span className="sb-item muted">파일을 열지 않음</span>}
      {file && <span className={`sb-item ${dirty ? 'sb-dirty' : ''}`}>{saving ? '저장 중…' : dirty ? '● 저장 안 됨' : '저장됨'}</span>}
      {dirtyCount > (dirty ? 1 : 0) && <span className="sb-item sb-dirty" title="저장하지 않은 다른 파일이 있습니다">다른 파일 {dirtyCount - (dirty ? 1 : 0)}개 저장 안 됨</span>}
      <span className="grow" />
      {showCursor && cursor && <span className="sb-item">줄 {cursor.line}, 칸 {cursor.col}</span>}
      {live && <span className="sb-item muted" title="저장하지 않은 편집으로 점검한 결과">편집 기준 점검</span>}
      <button className={`sb-item sb-btn ${counts.error ? 'sb-error' : ''}`} onClick={() => onCounts('error')} title="오류만 보기"><Icon name="error" size={12} />{counts.error}</button>
      <button className={`sb-item sb-btn ${counts.warning ? 'sb-warning' : ''}`} onClick={() => onCounts('warning')} title="경고만 보기"><Icon name="alert" size={12} />{counts.warning}</button>
      <button className="sb-item sb-btn" onClick={() => onCounts('all')} title="점검 전체 보기"><Icon name="info" size={12} />{counts.info}</button>
    </footer>
  );
}

/** 패널 너비를 끌어서 바꾸는 손잡이 */
function Resizer({ side, width, onResize }: { side: 'left' | 'right'; width: number; onResize: (w: number) => void }) {
  return (
    <div className="resizer" role="separator" aria-orientation="vertical" title="끌어서 너비 바꾸기 · 두 번 눌러 처음 너비로"
      onDoubleClick={() => onResize(side === 'left' ? 260 : 310)}
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        el.classList.add('dragging');
        const move = (ev: PointerEvent) => {
          const dx = ev.clientX - startX;
          onResize(Math.round(Math.min(560, Math.max(190, side === 'left' ? width + dx : width - dx))));
        };
        const up = () => { el.classList.remove('dragging'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
      }} />
  );
}

function NewInput({ placeholder, onDone, onCancel, initial = '' }: { placeholder: string; onDone: (v: string) => void; onCancel: () => void; initial?: string }) {
  const [v, setV] = useState(initial);
  return (
    <div className="new-input">
      <input autoFocus value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') onDone(v); if (e.key === 'Escape') onCancel(); }} />
      <button className="primary small" onClick={() => onDone(v)} disabled={!v.trim()}>만들기</button>
      <button className="icon-btn tiny" onClick={onCancel} title="그만두기 (Esc)"><Icon name="x" size={12} /></button>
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
      <div className="list-label">카드 없는 화자</div>
      {[...counts].map(([n, c]) => (
        <div key={n} className="char-item ghosted" onClick={() => onPick(n)} title="눌러서 이 이름으로 카드 만들기">
          <span className="avatar" style={{ background: speakerColor(n) }}>{n.slice(0, 1)}</span>
          <span className="char-text"><span className="char-name">{n}</span><span className="char-desc">대사 {c} · 눌러서 카드 만들기</span></span>
          <Icon name="plus" size={14} />
        </div>
      ))}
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
      <div className="cl-head">
        <span className="avatar lg" style={{ background: speakerColor(name) }}>{name.slice(0, 1)}</span>
        <div>
          <div className="cl-name">{name}</div>
          <div className="muted small">대사 {lines.length}줄 · 말투 맞추기용으로 모아 봤습니다</div>
        </div>
      </div>
      {lines.map((l, i) => (
        <div key={i} className="cl-line" onClick={() => onOpen(l.file, l.line)} title={`${l.file}:${l.line}`}>
          <span className="cl-node">{l.node}</span>
          <span className="cl-say">{l.kind !== 'line' && <span className="cl-opt">선택</span>}{l.text}</span>
        </div>
      ))}
      {lines.length === 0 && <p className="list-empty">아직 이 인물의 대사가 없습니다.</p>}
    </div>
  );
}

function Versions({ data, onSave, onDiff, onBaseline }: {
  data: ProjectData; onSave: (label: string, asBaseline: boolean) => void; onDiff: (from: string) => void; onBaseline: (id: string) => void;
}) {
  const [label, setLabel] = useState('');
  return (
    <div className="list">
      <div className="version-new">
        <input value={label} placeholder="판 이름 (선택, 예: 1차 퇴고)" onChange={(e) => setLabel(e.target.value)} />
        <div className="field-row">
          <button className="primary" onClick={() => { onSave(label, false); setLabel(''); }} title="지금 원고를 새 판으로 남깁니다">판 저장</button>
          <button onClick={() => { onSave(label, true); setLabel(''); }} title="지금 원고를 새 판으로 저장하고 기준판으로 삼습니다"><Icon name="star" size={13} />기준판 갱신</button>
        </div>
        <p className="list-hint">판은 지우지 않습니다. '비교' 는 기준판(★) 대비 지금 원고입니다.</p>
      </div>
      {data.versions.length === 0 && <p className="list-empty">아직 저장한 판이 없습니다.</p>}
      {[...data.versions].reverse().map((v) => (
        <div key={v.id} className={`version ${v.id === data.baseline ? 'is-base' : ''}`}>
          <div className="version-title">
            {v.id === data.baseline && <span className="base-pill"><Icon name="star" size={11} />기준판</span>}
            <b>{v.label || '(이름 없음)'}</b>
          </div>
          <div className="muted small">{fmtDate(v.createdAt)} · 파일 {v.files.length}</div>
          <div className="field-row">
            <button className="small" onClick={() => onDiff(v.id)}>지금과 비교</button>
            {v.id !== data.baseline && <button className="small ghost" onClick={() => onBaseline(v.id)}>기준판으로</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
