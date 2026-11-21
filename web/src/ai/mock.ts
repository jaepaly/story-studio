// 개발 확인용 가짜 AI 서버. 주소에 ?aimock=1 일 때만 불러온다(./api.ts).
// AI 를 부르지 않고 그럴듯한 진행·후보를 만들어 화면을 끝까지 돌려 보게 한다.
// 원고를 바꾸는 동작(넣기·맡기기·되돌리기)은 진짜 서버 API(/api/file, /api/notes, /api/versions)로 한다.
// 그래서 바깥 변경 감지·충돌 안내·비교 화면이 실제와 같은 길로 돈다.
// 작업 기록은 sessionStorage 에 남겨 새로 고침 뒤 되살리기도 확인할 수 있다.
import { api, ApiError, q, type FileData } from '../api';
import type {
  AiStatus, ApplyRequest, Candidate, HandoffRequest, Job, JobEvent, RevertRequest, Suggestion, SuggestRequest, TaskRequest,
} from '../../../src/ai/types';
import type { NotesData, NoteView } from '../notes/useNotes';
import { localPrompt } from './prompt';
import { mockMode } from './api';

const STORE = 'ss.aimock.jobs';
const BACKUP = 'ss.aimock.backup'; // 맡기기 전 파일 글(되돌리기용)

const now = () => new Date().toISOString();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 진행 패널·멈춤을 눈으로 볼 수 있게 일부러 천천히 */
const slow = (ms: number) => wait(ms * 3);

function load<T>(key: string, fb: T): T { try { return JSON.parse(sessionStorage.getItem(key) ?? '') as T; } catch { return fb; } }
function keep(key: string, v: unknown) { try { sessionStorage.setItem(key, JSON.stringify(v)); } catch { /* 무시 */ } }

const jobs: Record<string, Job> = load(STORE, {});
const listeners = new Map<string, Set<(e: JobEvent | null) => void>>();
const live = new Set<string>(); // 이 화면에서 돌고 있는 작업(새로 고침하면 비어 있다)
const save = () => keep(STORE, jobs);

function emit(id: string, level: JobEvent['level'], text: string) {
  const j = jobs[id]; if (!j) return;
  const e = { at: now(), level, text };
  j.events.push(e); save();
  listeners.get(id)?.forEach((l) => l(e));
}
function end(id: string, patch: Partial<Job>) {
  const j = jobs[id]; if (!j) return;
  Object.assign(j, patch, { endedAt: now() }); save();
  live.delete(id);
  listeners.get(id)?.forEach((l) => l(null));
}

async function notesOf(root: string, ids: string[]): Promise<NoteView[]> {
  const d = await api<NotesData>('GET', `/api/notes?${q({ root })}`);
  return ids.map((id) => d.notes.find((n) => n.id === id)).filter((n): n is NoteView => !!n);
}
const getFile = (root: string, path: string) => api<FileData>('GET', `/api/file?${q({ root, path })}`);

/** 줄 끝 태그(#line: 등)와 앞 들여쓰기를 떼어 둔다 */
function splitLine(raw: string) {
  const indent = /^\s*/u.exec(raw)![0];
  const body = raw.slice(indent.length);
  const tags = /(\s+#[^\s#]+)+\s*$/u.exec(body)?.[0] ?? '';
  return { indent, body: body.slice(0, body.length - tags.length), tags: tags.trimEnd() };
}

/** AI 없이 만드는 그럴듯한 후보: 짧게, 말끝 바꾸기, 쉼표 정리 */
function fakeCandidates(line: string, extra?: string): Candidate[] {
  const m = /^([^:{}<>]{1,20}):\s*(.*)$/u.exec(line);
  const who = m ? `${m[1]}: ` : '';
  const say = m ? m[2]! : line;
  const sentences = say.split(/(?<=[.!?…])\s+/u).filter(Boolean);
  const shorter = sentences.length > 1 ? sentences.slice(0, -1).join(' ') : say.replace(/,\s*/gu, ' ').replace(/\s+\S+$/u, '…');
  const softer = say.replace(/요([.!?]?)$/u, '요, 정말로$1').replace(/다\.$/u, '다. 정말이다.');
  const plain = say.replace(/…/gu, '. ').replace(/\s{2,}/gu, ' ').trim();
  const note = extra ? ` (덧붙임 「${extra}」 반영)` : '';
  const out: Candidate[] = [
    { text: who + shorter, why: `마지막 문장을 덜어 호흡을 짧게 했습니다${note}`, warnings: [] },
    { text: who + (softer !== say ? softer : say + ' 그렇죠?'), why: '말끝에 여운을 남겨 인물의 말투를 살렸습니다', warnings: [] },
    { text: who + (plain !== say ? plain : say.replace(/\.$/u, '!')), why: '말줄임표를 줄여 또렷하게 읽히게 했습니다', warnings: ['말투 점검: 이 인물 카드의 금지 표현과 겹치는지 확인해 주세요'] },
  ];
  return out.filter((c, i, a) => c.text !== line && a.findIndex((x) => x.text === c.text) === i).slice(0, 3);
}

function newJob(kind: Job['kind'], b: { root: string; agent: Job['agent']; noteIds: string[]; resumeJob?: string }): Job {
  const id = `${kind}-${Date.now().toString(36)}`;
  const j: Job = { id, kind, agent: b.agent, root: b.root, noteIds: b.noteIds, state: 'running', startedAt: now(), events: [],
    sessionId: (b.resumeJob && jobs[b.resumeJob]?.sessionId) || `mock-session-${id}` };
  jobs[id] = j; live.add(id); save();
  return j;
}

async function runSuggest(j: Job, b: SuggestRequest) {
  const id = j.id;
  const step = async (ms: number, text: string, raw?: string) => {
    await slow(ms);
    if (jobs[id]?.state !== 'running') throw new Error('stop');
    emit(id, 'info', text);
    if (raw) emit(id, 'raw', raw);
  };
  try {
    await step(300, `${j.agent === 'claude' ? 'Claude' : 'Codex'} 시작${b.resumeJob ? ' (앞 대화 이어서)' : ''}`, `{"type":"system","subtype":"init","session_id":"${j.sessionId}","tools":[]}`);
    const notes = await notesOf(b.root, b.noteIds);
    await step(500, `메모 ${notes.length}개와 둘레 대사 읽는 중`, `{"type":"assistant","message":{"content":[{"type":"text","text":"메모를 읽겠습니다."}]}}`);
    for (const f of new Set(notes.map((n) => n.file))) await step(450, `${f.split('/').pop()} 읽는 중`, `{"type":"tool_use","name":"Read","input":{"file_path":"${f}"}}`);
    if (mockMode() === 'fail') {
      emit(id, 'error', '에이전트가 응답 모양(JSON 스키마)을 지키지 않았습니다. 다시 받아 보세요.');
      return end(id, { state: 'failed', error: '응답 모양이 어긋났습니다(가짜 응답 fail 모드).' });
    }
    await step(700, '후보 쓰는 중', '{"type":"assistant","message":{"content":[{"type":"text","text":"후보를 정리합니다."}]}}');
    const suggestions: Suggestion[] = [];
    for (const n of notes) {
      const f = await getFile(b.root, n.file);
      const raw = f.content.split(/\r?\n/u)[n.resolved.line - 1] ?? '';
      const { body } = splitLine(raw);
      const original = raw.trim();
      if (!body.trim() || body.trim().startsWith('<<')) {
        suggestions.push({ noteId: n.id, file: n.file, line: n.resolved.line, original, candidates: [], comment: '명령 줄이라 글을 바꾸지 않았습니다. 그대로 두는 편이 낫겠습니다.' });
        continue;
      }
      suggestions.push({ noteId: n.id, file: n.file, line: n.resolved.line, original, candidates: fakeCandidates(body.trim(), b.extra) });
    }
    await step(300, `후보 ${suggestions.reduce((s, x) => s + x.candidates.length, 0)}개를 점검했습니다`);
    end(id, { state: 'done', suggestions });
  } catch (e) {
    if ((e as Error).message !== 'stop') { emit(id, 'error', (e as Error).message); end(id, { state: 'failed', error: (e as Error).message }); }
  }
}

async function runTask(j: Job, b: TaskRequest) {
  const id = j.id;
  const alive = () => jobs[id]?.state === 'running';
  try {
    emit(id, 'info', '보내기 전 판을 저장하는 중');
    const v = await api<{ id: string }>('POST', '/api/versions', { root: b.root, label: 'AI 맡기기 전' });
    emit(id, 'raw', `{"version":"${v.id}"}`);
    await slow(400); if (!alive()) return;
    emit(id, 'info', `${j.agent === 'claude' ? 'Claude' : 'Codex'} 에게 메모 ${b.noteIds.length}개를 맡겼습니다`);
    const notes = await notesOf(b.root, b.noteIds);
    const backup = load<Record<string, Record<string, string>>>(BACKUP, {});
    const changed = new Set<string>();
    const outside: { file: string; line: number; text: string }[] = [];
    const replies: { noteId: string; text: string }[] = [];
    for (const n of notes) {
      await slow(700); if (!alive()) return;
      emit(id, 'info', `${n.file.split('/').pop()}:${n.resolved.line} 고치는 중`);
      emit(id, 'raw', `{"type":"tool_use","name":"Edit","input":{"file_path":"${n.file}"}}`);
      const f = await getFile(b.root, n.file);
      ((backup[id] ??= {})[n.file] ??= f.content);
      const eol = f.content.includes('\r\n') ? '\r\n' : '\n';
      const lines = f.content.split(/\r?\n/u);
      const i = n.resolved.line - 1;
      const { indent, body, tags } = splitLine(lines[i] ?? '');
      const c = body.trim().startsWith('<<') ? undefined : fakeCandidates(body.trim(), b.extra)[0];
      if (!c) {
        replies.push({ noteId: n.id, text: '명령 줄이라 그대로 두었습니다.' });
        await api('POST', '/api/notes', { root: b.root, op: 'reply', id: n.id, text: '명령 줄이라 그대로 두었습니다.', author: '에이전트' });
        continue;
      }
      lines[i] = indent + c.text + (tags ? ' ' + tags : '');
      // 메모 밖 수정 보이기: 바로 다음 대사 줄의 말줄임표를 바꾼다(실제 AI 가 이런 일을 할 수 있다는 예)
      const k = lines.findIndex((l, x) => x > i && l.includes('…'));
      if (k > 0 && outside.length === 0) { lines[k] = lines[k]!.replace('…', '...'); outside.push({ file: n.file, line: k + 1, text: lines[k]!.trim() }); }
      await api('PUT', '/api/file', { root: b.root, path: n.file, content: lines.join(eol), hash: f.hash });
      changed.add(n.file);
      replies.push({ noteId: n.id, text: `${c.why}. 「${c.text}」` });
      await api('POST', '/api/notes', { root: b.root, op: 'reply', id: n.id, text: `${c.why}. 「${c.text}」`, author: '에이전트' });
      await api('POST', '/api/notes', { root: b.root, op: 'status', id: n.id, status: '반영됨' });
    }
    keep(BACKUP, backup);
    emit(id, 'info', `파일 ${changed.size}개를 고쳤습니다`);
    end(id, { state: 'done', task: { versionId: v.id, changedFiles: [...changed], outsideNotes: outside, replies } });
  } catch (e) {
    emit(id, 'error', (e as Error).message);
    end(id, { state: 'failed', error: (e as Error).message });
  }
}

async function apply(b: ApplyRequest) {
  await wait(250);
  const f = await getFile(b.root, b.file);
  const eol = f.content.includes('\r\n') ? '\r\n' : '\n';
  const lines = f.content.split(/\r?\n/u);
  const cur = lines[b.line - 1];
  if (cur === undefined || cur.trim() !== b.original.trim()) throw new ApiError('그사이 줄이 바뀌었습니다.', 409, { current: cur?.trim() ?? '' });
  const { indent, tags } = splitLine(cur);
  lines[b.line - 1] = indent + b.text.trim() + (tags && !b.text.includes(tags.trim()) ? ' ' + tags : '');
  const r = await api<{ hash: string }>('PUT', '/api/file', { root: b.root, path: b.file, content: lines.join(eol), hash: f.hash });
  await api('POST', '/api/notes', { root: b.root, op: 'reply', id: b.noteId, text: `후보로 고침: ${b.text.trim()}`, author: '사용자' });
  await api('POST', '/api/notes', { root: b.root, op: 'status', id: b.noteId, status: '반영됨' });
  return r;
}

async function revert(b: RevertRequest) {
  const backup = load<Record<string, Record<string, string>>>(BACKUP, {});
  const jobId = Object.keys(jobs).find((k) => jobs[k]!.task?.versionId === b.versionId);
  const old = jobId ? backup[jobId]?.[b.file] : undefined;
  if (old === undefined) throw new ApiError('가짜 응답: 이 판의 파일 글을 기억하지 못합니다(새로 고침 전 작업).', 404);
  const f = await getFile(b.root, b.file);
  // 가짜 응답은 노드만 골라 되돌리지 못해 파일 전체를 되돌린다
  await api('PUT', '/api/file', { root: b.root, path: b.file, content: old, hash: f.hash });
  return { files: [b.file] };
}

function status(): AiStatus {
  if (mockMode() === 'noai') return { agents: [{ id: 'claude', installed: false, usable: false, problem: 'claude 명령을 찾지 못했습니다' }, { id: 'codex', installed: false, usable: false, problem: 'codex 명령을 찾지 못했습니다' }], orca: { installed: false } };
  return {
    agents: [
      { id: 'claude', installed: true, version: '2.3.1 (가짜)', usable: true },
      { id: 'codex', installed: true, version: '0.31.0 (가짜)', usable: false, problem: '이 판은 --output-schema 를 지원하지 않습니다. 0.40 이상으로 올려 주세요.' },
    ],
    orca: { installed: true, version: '1.8.0 (가짜)' },
  };
}

/** ./api.ts 의 call() 이 실제 fetch 대신 부른다 */
export async function handle(method: string, url: string, body: any): Promise<unknown> {
  const u = new URL(url, location.origin);
  const route = `${method} ${u.pathname}`;
  await wait(120);
  switch (route) {
    case 'GET /api/ai/status': return status();
    case 'POST /api/ai/suggest': {
      if (!body.noteIds?.length) throw new ApiError('고른 메모가 없습니다.', 400);
      const j = newJob('suggest', body); runSuggest(j, body); return { job: j.id };
    }
    case 'POST /api/ai/task': {
      if (!body.noteIds?.length) throw new ApiError('고른 메모가 없습니다.', 400);
      const j = newJob('task', body); runTask(j, body); return { job: j.id };
    }
    case 'GET /api/ai/job': {
      const j = jobs[u.searchParams.get('id') ?? ''];
      if (!j) throw new ApiError('작업을 찾지 못했습니다(이미 지워졌을 수 있습니다).', 404);
      // 새로 고침으로 끊긴 가짜 작업은 그 자리에서 멈춘 것으로 친다
      if (j.state === 'running' && !live.has(j.id)) { emit(j.id, 'error', '화면을 새로 고쳐 가짜 작업이 끊겼습니다.'); end(j.id, { state: 'cancelled' }); }
      const since = Number(u.searchParams.get('since') ?? 0);
      return { ...j, events: j.events.slice(since) };
    }
    case 'POST /api/ai/cancel': {
      const j = jobs[body.id];
      if (!j) throw new ApiError('작업을 찾지 못했습니다.', 404);
      if (j.state === 'running') { emit(j.id, 'info', '멈춤을 눌러 그만두었습니다'); end(j.id, { state: 'cancelled' }); }
      return j;
    }
    case 'POST /api/ai/apply': return apply(body);
    case 'POST /api/ai/revert': return revert(body);
    case 'POST /api/ai/handoff': {
      const b = body as HandoffRequest;
      const notes = await notesOf(b.root, b.noteIds);
      const s = status();
      return { via: s.orca.installed ? 'orca' : 'terminal', detail: s.orca.installed ? 'orca agent launch (가짜)' : 'wt.exe (가짜)', prompt: localPrompt(b.root, notes) };
    }
    case 'POST /api/ai/prompt': return { prompt: localPrompt(body.root, await notesOf(body.root, body.noteIds)) };
    default: throw new ApiError(`가짜 응답에 없는 요청: ${route}`, 404);
  }
}

/** ./api.ts 의 followJob() 이 가짜 응답일 때 부른다 */
export function follow(id: string, since: number, onEvent: (e: JobEvent) => void, onEnd: (j: Job) => void, signal: AbortSignal) {
  const j = jobs[id];
  if (!j) return;
  j.events.slice(since).forEach(onEvent);
  if (j.state !== 'running' || !live.has(id)) { handle('GET', `/api/ai/job?id=${id}`, undefined).then((x) => onEnd(x as Job)); return; }
  const set = listeners.get(id) ?? new Set();
  const l = (e: JobEvent | null) => { if (e) onEvent(e); else { set.delete(l); onEnd(jobs[id]!); } };
  set.add(l); listeners.set(id, set);
  signal.addEventListener('abort', () => set.delete(l));
}
