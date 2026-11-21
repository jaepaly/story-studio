// AI 연결 상태: 에이전트 고르기, 메모 고르기, 작업 보내기·따라가기, 후보 모아 두기, 넣기·되돌리기.
// 후보는 작업 결과라 서버에만 있다. 작업 id 를 sessionStorage 에 두고 새로 고침하면 GET /api/ai/job 으로 되살린다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api';
import { usePersistent } from '../prefs';
import type { NoteView } from '../notes/useNotes';
import { aiApi, followJob, type AgentId, type AiStatus, type Job, type JobKind, type Suggestion } from './api';
import { localPrompt } from './prompt';

type Notify = (n: { kind: 'error' | 'ok'; text: string }) => void;

export const AGENT_LABEL: Record<AgentId, string> = { claude: 'Claude', codex: 'Codex' };

/** sessionStorage 에 남기는 것: 마지막 작업, 후보가 살아 있는 작업들, 넣거나 버린 후보(메모 id → 작업 id) */
interface Saved { current?: string; jobs: string[]; handled: Record<string, string> }
const MAX_JOBS = 6;

function readSaved(key: string): Saved {
  try { const v = JSON.parse(sessionStorage.getItem(key) ?? ''); if (v && Array.isArray(v.jobs)) return { handled: {}, ...v }; } catch { /* 없음 */ }
  return { jobs: [], handled: {} };
}

export interface LiveSuggestion extends Suggestion { jobId: string }

interface Options {
  root: string;
  notes: NoteView[];
  notify: Notify;
}

export function useAi({ root, notes, notify }: Options) {
  const key = `ss.ai.${root}`;
  const [status, setStatus] = useState<AiStatus>();
  const [statusErr, setStatusErr] = useState<string>();
  const [agent, setAgent] = usePersistent<AgentId>('ss.ai.agent', 'claude');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [extra, setExtra] = useState('');
  const [current, setCurrent] = useState<Job>();
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [saved, setSavedRaw] = useState<Saved>(() => readSaved(key));
  /** 넣기에서 409 가 난 메모 */
  const [stale, setStale] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string>(); // 지금 보내는 요청 이름(단추 막기)
  const stopRef = useRef<(() => void) | undefined>(undefined);

  const setSaved = useCallback((f: (s: Saved) => Saved) => {
    setSavedRaw((s) => {
      const n = f(s);
      try { sessionStorage.setItem(key, JSON.stringify(n)); } catch { /* 무시 */ }
      return n;
    });
  }, [key]);

  // ---- 에이전트 상태 ----
  const refreshStatus = useCallback(async () => {
    setStatusErr(undefined);
    try { setStatus(await aiApi.status()); }
    catch (e) {
      setStatus(undefined);
      setStatusErr(e instanceof ApiError && e.status === 404 ? '이 서버는 AI 연결을 아직 모릅니다(앱을 새 판으로 다시 켜 주세요).' : (e as Error).message);
    }
  }, []);
  useEffect(() => { refreshStatus(); }, [refreshStatus]);

  const agentState = useCallback((id: AgentId): { ok: boolean; installed: boolean; reason?: string; version?: string } => {
    const a = status?.agents.find((x) => x.id === id);
    if (!status) return { ok: false, installed: false, reason: statusErr ?? '상태를 확인하는 중' };
    if (!a || !a.installed) return { ok: false, installed: false, reason: a?.problem ?? `${AGENT_LABEL[id]} 가 이 PC에 없습니다` };
    if (!a.usable) return { ok: false, installed: true, reason: a.problem ?? '이 판은 앱이 쓰는 옵션을 지원하지 않습니다', version: a.version };
    return { ok: true, installed: true, version: a.version };
  }, [status, statusErr]);

  // ---- 메모 고르기: 열린 메모만, 없어진 메모는 뺀다 ----
  const openIds = useMemo(() => new Set(notes.filter((n) => n.status === '열림').map((n) => n.id)), [notes]);
  useEffect(() => {
    setSelected((s) => { const n = new Set([...s].filter((id) => openIds.has(id))); return n.size === s.size ? s : n; });
  }, [openIds]);
  const toggle = useCallback((id: string, on?: boolean) => setSelected((s) => {
    const n = new Set(s); if (on ?? !n.has(id)) n.add(id); else n.delete(id); return n;
  }), []);
  const selectOnly = useCallback((ids: string[]) => setSelected(new Set(ids)), []);

  // ---- 작업 따라가기 ----
  const remember = useCallback((j: Job) => {
    setJobs((m) => ({ ...m, [j.id]: j }));
    setCurrent((c) => (c?.id === j.id || !c ? j : c));
  }, []);

  const follow = useCallback((j: Job) => {
    stopRef.current?.();
    let acc = j;
    stopRef.current = followJob(j.id, j.events, {
      event: (e) => { acc = { ...acc, events: [...acc.events, e] }; remember(acc); },
      end: (fin) => {
        // 끝 알림의 events 는 처음부터일 수도 일부일 수도 있다. 받은 것이 더 길면 그쪽을 쓴다
        const done = { ...fin, events: fin.events.length >= acc.events.length ? fin.events : acc.events };
        remember(done);
        if (done.state === 'done' && done.kind === 'suggest') {
          const n = done.suggestions?.reduce((s, x) => s + x.candidates.length, 0) ?? 0;
          notify({ kind: 'ok', text: n ? `후보 ${n}개가 왔습니다. 메모 카드에서 고르세요.` : 'AI 가 후보를 내지 않았습니다. 메모 카드의 말을 확인하세요.' });
        }
        if (done.state === 'done' && done.kind === 'task') notify({ kind: 'ok', text: `맡긴 일이 끝났습니다. 바뀐 파일 ${done.task?.changedFiles.length ?? 0}개.` });
      },
      lost: (msg) => notify({ kind: 'error', text: `작업 진행을 받지 못하고 있습니다: ${msg}` }),
    });
  }, [remember, notify]);
  useEffect(() => () => stopRef.current?.(), []);

  // 새로 고침 뒤 되살리기
  useEffect(() => {
    let off = false;
    (async () => {
      const s = readSaved(key);
      const ids = [...new Set([...s.jobs, ...(s.current ? [s.current] : [])])];
      const got: Record<string, Job> = {};
      for (const id of ids) {
        try { got[id] = await aiApi.job(id); } catch { /* 지워진 작업 */ }
      }
      if (off) return;
      setJobs(got);
      setSaved((x) => ({ ...x, jobs: x.jobs.filter((id) => got[id]), current: x.current && got[x.current] ? x.current : undefined }));
      const cur = s.current ? got[s.current] : undefined;
      if (cur) { setCurrent(cur); if (cur.state === 'running') follow(cur); }
    })();
    return () => { off = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useCallback(async (kind: JobKind, o: { noteIds?: string[]; extra?: string; resumeJob?: string } = {}) => {
    const noteIds = o.noteIds ?? [...selected];
    if (!noteIds.length) { notify({ kind: 'error', text: '먼저 메모를 골라 주세요.' }); return false; }
    setBusy(kind);
    try {
      const body = { root, agent, noteIds, extra: (o.extra ?? extra).trim() || undefined, resumeJob: o.resumeJob };
      const r = kind === 'suggest' ? await aiApi.suggest(body) : await aiApi.task(body);
      const j: Job = { id: r.job, kind, agent, root, noteIds, state: 'running', startedAt: new Date().toISOString(), events: [] };
      setJobs((m) => ({ ...m, [j.id]: j }));
      setCurrent(j);
      setStale((s) => { const n = { ...s }; for (const id of noteIds) delete n[id]; return n; });
      setSaved((s) => ({ ...s, current: j.id, jobs: [...s.jobs.filter((x) => x !== j.id), j.id].slice(-MAX_JOBS) }));
      follow(j);
      if (o.extra === undefined) setExtra('');
      return true;
    } catch (e) {
      notify({ kind: 'error', text: `보내지 못했습니다: ${(e as Error).message}` });
      return false;
    } finally { setBusy(undefined); }
  }, [selected, root, agent, extra, notify, follow, setSaved]);

  const cancel = useCallback(async () => {
    if (!current || current.state !== 'running') return;
    setBusy('cancel');
    try { const j = await aiApi.cancel(current.id); stopRef.current?.(); remember({ ...j, events: j.events.length >= current.events.length ? j.events : current.events }); }
    catch (e) { notify({ kind: 'error', text: `멈추지 못했습니다: ${(e as Error).message}` }); }
    finally { setBusy(undefined); }
  }, [current, remember, notify]);

  /** 진행·결과 카드 닫기(후보는 메모 카드에 남는다) */
  const closeCurrent = useCallback(() => {
    if (current?.state === 'running') return;
    setCurrent(undefined);
    setSaved((s) => ({ ...s, current: undefined, jobs: current?.kind === 'task' ? s.jobs.filter((x) => x !== current.id) : s.jobs }));
  }, [current, setSaved]);

  // ---- 후보 ----
  const suggestions = useMemo(() => {
    const m = new Map<string, LiveSuggestion>();
    for (const id of saved.jobs) {
      const j = jobs[id];
      if (!j || j.kind !== 'suggest' || j.state !== 'done') continue;
      for (const s of j.suggestions ?? []) {
        if (saved.handled[s.noteId] === id) { m.delete(s.noteId); continue; }
        m.set(s.noteId, { ...s, jobId: id });
      }
    }
    // 이미 닫았거나 지운 메모의 후보는 보이지 않는다
    for (const id of [...m.keys()]) if (!notes.some((n) => n.id === id && n.status === '열림')) m.delete(id);
    return m;
  }, [saved, jobs, notes]);

  /** 지금 다시 받는 중인 메모 */
  const pending = useMemo(() => new Set(current?.state === 'running' && current.kind === 'suggest' ? current.noteIds : []), [current]);

  const dismiss = useCallback((noteId: string) => {
    const s = suggestions.get(noteId);
    if (s) setSaved((x) => ({ ...x, handled: { ...x.handled, [noteId]: s.jobId } }));
  }, [suggestions, setSaved]);
  const dismissAll = useCallback(() => {
    setSaved((x) => {
      const handled = { ...x.handled };
      for (const [id, s] of suggestions) handled[id] = s.jobId;
      return { ...x, handled };
    });
  }, [suggestions, setSaved]);

  const apply = useCallback(async (noteId: string, text: string): Promise<boolean> => {
    const s = suggestions.get(noteId);
    if (!s || !text.trim()) return false;
    setBusy('apply:' + noteId);
    try {
      await aiApi.apply({ root, noteId, file: s.file, line: s.line, original: s.original, text: text.trim() });
      setSaved((x) => ({ ...x, handled: { ...x.handled, [noteId]: s.jobId } }));
      notify({ kind: 'ok', text: `${s.file.split('/').pop()}:${s.line} 에 넣었습니다. 메모는 '반영됨' 으로 옮겼습니다.` });
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setStale((m) => ({ ...m, [noteId]: '줄이 바뀌었습니다. 다시 받으세요.' }));
      else notify({ kind: 'error', text: `넣지 못했습니다: ${(e as Error).message}` });
      return false;
    } finally { setBusy(undefined); }
  }, [suggestions, root, notify, setSaved]);

  // ---- 맡기기 결과 ----
  const revert = useCallback(async (versionId: string, file: string, node?: string) => {
    setBusy('revert');
    try {
      const r = await aiApi.revert({ root, versionId, file, node });
      notify({ kind: 'ok', text: `${node ? `${node} 노드` : file} 를 맡기기 전으로 되돌렸습니다 (${r.files.length}개 파일).` });
      return true;
    } catch (e) { notify({ kind: 'error', text: `되돌리지 못했습니다: ${(e as Error).message}` }); return false; }
    finally { setBusy(undefined); }
  }, [root, notify]);

  // ---- 이어 하기 · 복사 ----
  /** Orca 에 등록되지 않은 폴더라 등록할지 물어야 할 때 true */
  const [askRegister, setAskRegister] = useState(false);
  const handoff = useCallback(async (orcaRegister?: 'yes' | 'no') => {
    const noteIds = [...selected];
    if (!noteIds.length) { notify({ kind: 'error', text: '먼저 메모를 골라 주세요.' }); return; }
    setBusy('handoff');
    try {
      const r = await aiApi.handoff({ root, agent, noteIds, fromJob: current?.id, orcaRegister });
      setAskRegister(false);
      notify({ kind: 'ok', text: r.via === 'orca' ? 'Orca 탭을 열었습니다.' : '터미널 창을 열었습니다.' });
    } catch (e) {
      if ((e as { status?: number }).status === 428) { setAskRegister(true); return; }
      setAskRegister(false);
      notify({ kind: 'error', text: `이어 하기를 열지 못했습니다: ${(e as Error).message}` });
    }
    finally { setBusy(undefined); }
  }, [selected, root, agent, current, notify]);

  /** 지시문을 클립보드에 넣는다. 못 넣으면 글을 돌려줘 화면에 보이게 한다 */
  const copy = useCallback(async (): Promise<string | undefined> => {
    const noteIds = [...selected];
    if (!noteIds.length) { notify({ kind: 'error', text: '먼저 메모를 골라 주세요.' }); return; }
    setBusy('copy');
    let text: string;
    try { text = (await aiApi.prompt(root, noteIds)).prompt; }
    catch { text = localPrompt(root, notes.filter((n) => selected.has(n.id))); }
    finally { setBusy(undefined); }
    try {
      // 권한 창이 뜨거나 창에 포커스가 없으면 끝나지 않을 수 있어 잠깐만 기다린다
      await Promise.race([navigator.clipboard.writeText(text), new Promise((_, no) => setTimeout(() => no(new Error('시간 초과')), 1500))]);
      notify({ kind: 'ok', text: `메모 ${noteIds.length}개 지시문을 복사했습니다. 에이전트 창에 붙여 넣으세요.` });
      return undefined;
    } catch { return text; }
  }, [selected, root, notes, notify]);

  const candidateIds = useMemo(() => new Set(suggestions.keys()), [suggestions]);

  return {
    status, statusErr, refreshStatus, agent, setAgent, agentState,
    selected, toggle, selectOnly, openIds, extra, setExtra,
    current, start, cancel, closeCurrent, busy,
    suggestions, pending, stale, dismiss, dismissAll, apply, candidateIds,
    revert, handoff, copy, askRegister, setAskRegister,
  };
}

export type AiState = ReturnType<typeof useAi>;
