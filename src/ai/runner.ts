// AI 작업(Job) 관리. 메모리에만 둔다(서버를 끄면 사라진다).
// 한 프로젝트에 한 번에 하나만 돈다. 취소는 프로세스 트리를 통째로 끈다.
// 프롬프트·스키마는 인자가 아니라 stdin 과 임시 파일로 넘긴다(셸을 거치지 않는다).

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyNoteOp, findNote, notesRelPath, readNotes } from '../notesStore.js';
import { loadProject, type Project } from '../project.js';
import { saveVersion } from '../versions.js';
import { resolveCommand, type Command } from './agents.js';
import { buildContext, shortName, splitLines, type BuiltContext } from './context.js';
import { candidateWarnings, computeChanges, snapshotEditable } from './edit.js';
import { SUGGEST_SCHEMA, TASK_SCHEMA, suggestSystemPrompt, suggestUserPrompt, taskSystemPrompt, taskUserPrompt } from './prompts.js';
import type { AgentId, Job, JobEvent, JobKind, Suggestion, TaskResult } from './types.js';

export class JobError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const SUGGEST_TIMEOUT_MS = 3 * 60_000;
export const TASK_TIMEOUT_MS = 20 * 60_000;
const KEEP_JOBS = 50;
const TASK_TOOLS = 'Read,Edit,Write,Glob,Grep';

// ---------------- 명령 인자(셸 없이 배열로) ----------------

export interface ClaudeArgsOpts { systemPromptFile: string; schema: object; model: string; resume?: string }

const CLAUDE_SLIM = ['--strict-mcp-config', '--disable-slash-commands', '--setting-sources', ''];

export function claudeSuggestArgs(o: ClaudeArgsOpts): string[] {
  return ['-p', '--output-format', 'json', '--tools', '', ...CLAUDE_SLIM,
    '--system-prompt-file', o.systemPromptFile, '--json-schema', JSON.stringify(o.schema), '--model', o.model,
    ...(o.resume ? ['--resume', o.resume] : [])];
}

export function claudeTaskArgs(o: ClaudeArgsOpts): string[] {
  return ['-p', '--output-format', 'stream-json', '--verbose', '--tools', TASK_TOOLS, '--allowedTools', TASK_TOOLS,
    '--permission-mode', 'acceptEdits', ...CLAUDE_SLIM,
    '--system-prompt-file', o.systemPromptFile, '--json-schema', JSON.stringify(o.schema), '--model', o.model,
    ...(o.resume ? ['--resume', o.resume] : [])];
}

export interface CodexArgsOpts { root: string; schemaFile: string; sandbox: 'read-only' | 'workspace-write'; model?: string; resume?: string }

/** codex exec. 전역 설정(플러그인·MCP)은 싣지 않는다. resume 은 exec 옵션 뒤에 하위 명령으로 */
export function codexArgs(o: CodexArgsOpts): string[] {
  const head = ['exec', '-s', o.sandbox, '--ignore-user-config', '-c', 'windows.sandbox="unelevated"',
    '--skip-git-repo-check', '-C', o.root, ...(o.model ? ['-m', o.model] : [])];
  const tail = ['--output-schema', o.schemaFile, '--json'];
  return o.resume ? [...head, 'resume', ...tail, o.resume, '-'] : [...head, ...tail, '-'];
}

/** codex 를 --ignore-user-config 로 부르므로, 사용자가 ~/.codex/config.toml 에 정한 모델만 읽어 넘긴다 */
export function codexUserModel(home = os.homedir()): string | undefined {
  try {
    const text = fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'), 'utf8');
    const top = text.split(/^\[/mu)[0] ?? '';
    return /^model\s*=\s*"([^"]+)"/mu.exec(top)?.[1];
  } catch { return undefined; }
}

// ---------------- 결과 읽기 ----------------

export interface AgentOutcome {
  structured?: unknown;
  sessionId?: string;
  costUsd?: number;
  isError: boolean;
  error?: string;
  usage?: string;
}

/** claude -p --output-format json 의 결과 한 덩어리 */
export function parseClaudeJson(stdout: string): AgentOutcome {
  const text = stdout.trim();
  let j: any;
  try { j = JSON.parse(text); } catch {
    // 앞에 다른 줄이 섞였으면 마지막 줄을 본다
    try { j = JSON.parse(text.split(/\r?\n/u).filter(Boolean).pop() ?? ''); } catch { return { isError: true, error: `claude 결과를 읽지 못했습니다: ${text.slice(0, 300)}` }; }
  }
  return claudeResult(j);
}

function claudeResult(j: any): AgentOutcome {
  const u = j?.usage;
  const usage = u ? `입력 ${(u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)} · 출력 ${u.output_tokens ?? 0} 토큰` : undefined;
  const isError = !!j?.is_error || j?.subtype?.startsWith?.('error') === true;
  return {
    structured: j?.structured_output, sessionId: j?.session_id, costUsd: typeof j?.total_cost_usd === 'number' ? j.total_cost_usd : undefined,
    isError, error: isError ? String(j?.result ?? j?.subtype ?? '알 수 없는 오류') : undefined, usage,
  };
}

/** 진행 줄 하나를 읽은 결과 */
export interface StreamStep { info?: string[]; error?: string; sessionId?: string; final?: AgentOutcome }

/** claude stream-json 한 줄 → 진행 표시. root 를 주면 Edit 대상 노드 이름을 찾아 붙인다 */
export function claudeStreamStep(line: string, root?: string): StreamStep {
  let j: any;
  try { j = JSON.parse(line); } catch { return {}; }
  if (j.type === 'system' && j.subtype === 'init') return { sessionId: j.session_id, info: ['에이전트 시작'] };
  if (j.type === 'result') return { final: claudeResult(j), sessionId: j.session_id };
  if (j.type === 'assistant' && Array.isArray(j.message?.content)) {
    const info: string[] = [];
    for (const c of j.message.content) {
      if (c.type === 'tool_use') { const s = describeTool(c.name, c.input ?? {}, root); if (s) info.push(s); }
      else if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) info.push(oneLine(c.text, 120));
    }
    return { info };
  }
  if (j.type === 'user' && Array.isArray(j.message?.content)) {
    const errs = j.message.content.filter((c: any) => c.type === 'tool_result' && c.is_error);
    if (errs.length) return { info: errs.map((c: any) => `도구 오류: ${oneLine(typeof c.content === 'string' ? c.content : JSON.stringify(c.content), 160)}`) };
  }
  return {};
}

function oneLine(s: string, max: number) {
  const t = s.replace(/\s+/gu, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

function relName(root: string | undefined, p: string): string {
  if (!p) return '';
  if (root && path.isAbsolute(p)) {
    const r = path.relative(root, p);
    if (!r.startsWith('..')) return r.split(path.sep).join('/');
  }
  return p.split('\\').join('/');
}

/** Edit 이 고치는 노드 제목(위로 올라가며 가장 가까운 title: 줄).
 *  이 줄을 읽을 때 이미 고쳐졌을 수 있어, old_string 이 없으면 new_string 으로 찾는다 */
function nodeOfEdit(root: string | undefined, file: string, oldString: unknown, newString?: unknown): string | undefined {
  if (!root || typeof oldString !== 'string' || !oldString || !file.endsWith('.yarn')) return undefined;
  try {
    const content = fs.readFileSync(path.isAbsolute(file) ? file : path.join(root, file), 'utf8');
    let at = content.indexOf(oldString);
    if (at < 0 && typeof newString === 'string' && newString) at = content.indexOf(newString);
    if (at < 0) return undefined;
    const before = content.slice(0, at).split(/\r\n|\r|\n/u);
    for (let i = before.length - 1; i >= 0; i--) {
      const m = /^title:\s*(\S+)/u.exec(before[i]!.trim());
      if (m) return m[1];
    }
    return undefined;
  } catch { return undefined; }
}

function describeTool(name: string, input: any, root?: string): string | undefined {
  const file = relName(root, String(input.file_path ?? input.path ?? ''));
  switch (name) {
    case 'Read': return `${shortName(file)} 읽는 중`;
    case 'Edit': case 'MultiEdit': {
      const node = nodeOfEdit(root, file, input.old_string ?? input.edits?.[0]?.old_string, input.new_string ?? input.edits?.[0]?.new_string);
      return `${shortName(file)}${node ? ` · ${node}` : ''} 고치는 중`;
    }
    case 'Write': return `${shortName(file)} 쓰는 중`;
    case 'Glob': return `파일 찾는 중: ${input.pattern ?? ''}`;
    case 'Grep': return `글 찾는 중: ${input.pattern ?? ''}`;
    case 'StructuredOutput': return '보고 정리 중';
    default: return `${name} 쓰는 중`;
  }
}

/** codex exec --json 한 줄 → 진행 표시 */
export function codexStreamStep(line: string, root?: string): StreamStep & { message?: string } {
  let j: any;
  try { j = JSON.parse(line); } catch { return {}; }
  switch (j.type) {
    case 'thread.started': return { sessionId: j.thread_id, info: ['에이전트 시작'] };
    case 'turn.failed': return { error: String(j.error?.message ?? '작업이 실패했습니다.') };
    case 'error': return { error: String(j.message ?? '오류') };
    case 'turn.completed': {
      const u = j.usage;
      return u ? { info: [`토큰: 입력 ${u.input_tokens ?? 0}(캐시 ${u.cached_input_tokens ?? 0}) · 출력 ${u.output_tokens ?? 0}`] } : {};
    }
    case 'item.started': case 'item.completed': {
      const it = j.item ?? {};
      const done = j.type === 'item.completed';
      if (it.type === 'agent_message' && done) return { message: String(it.text ?? '') };
      if (it.type === 'command_execution') {
        // codex 는 Windows 에서 명령을 powershell.exe -Command '…' 로 감싼다. 앞부분은 떼고 보인다
        const c = oneLine(String(it.command ?? '').replace(/^"?[^"]*?powershell(?:\.exe)?"?\s+-Command\s+/iu, ''), 100);
        if (!done) return { info: [`명령 실행: ${c}`] };
        return it.exit_code && it.exit_code !== 0 ? { info: [`명령 실패(${it.exit_code}): ${c}`] } : {};
      }
      if (it.type === 'file_change' && done) return { info: (it.changes ?? []).map((c: any) => `${shortName(relName(root, String(c.path ?? '')))} ${c.kind === 'add' ? '만듦' : c.kind === 'delete' ? '지움' : '고침'}`) };
      if (it.type === 'error') return {}; // 설정 경고 등은 raw 로만
      if (it.type === 'reasoning' && done && it.text) return { info: [oneLine(String(it.text), 120)] };
      return {};
    }
    default: return {};
  }
}

/** codex 의 마지막 agent_message(스키마 맞춘 JSON 글)를 읽는다 */
export function parseCodexOutput(stdout: string): AgentOutcome {
  let sessionId: string | undefined; let message: string | undefined; let error: string | undefined; let usage: string | undefined;
  for (const line of stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const s = codexStreamStep(line);
    if (s.sessionId) sessionId = s.sessionId;
    if (s.message !== undefined) message = s.message;
    if (s.error) error = s.error;
    if (s.info?.[0]?.startsWith('토큰')) usage = s.info[0];
  }
  if (message === undefined) return { isError: true, error: error ?? 'codex 가 답을 내지 않았습니다.', sessionId, usage };
  try { return { structured: JSON.parse(message), sessionId, isError: false, usage }; } catch {
    return { isError: true, error: `codex 답이 JSON 이 아닙니다: ${message.slice(0, 200)}`, sessionId, usage };
  }
}

/** AI 답 → 화면용 Suggestion. 보낸 적 없는 noteId 는 버린다 */
export function toSuggestions(ctx: BuiltContext, structured: unknown): Suggestion[] {
  const list = (structured as any)?.suggestions;
  const got = new Map<string, any>();
  if (Array.isArray(list)) for (const s of list) if (s && typeof s.noteId === 'string') got.set(s.noteId, s);
  return ctx.items.map((it) => {
    const s = got.get(it.note.id);
    const fullLine = currentLine(ctx.project, it.file, it.line) ?? it.original;
    const candidates = (Array.isArray(s?.candidates) ? s.candidates : [])
      .filter((c: any) => c && typeof c.text === 'string' && c.text.trim())
      .slice(0, 3)
      .map((c: any) => ({ text: String(c.text).trim(), why: String(c.why ?? '').trim(), warnings: candidateWarnings(ctx.project, fullLine, String(c.text)) }));
    const comment = typeof s?.comment === 'string' && s.comment.trim() ? s.comment.trim() : (s ? undefined : 'AI 가 이 메모에 답하지 않았습니다.');
    return { noteId: it.note.id, file: it.file, line: it.line, original: it.original, candidates, ...(comment ? { comment } : {}) };
  });
}

function currentLine(project: Project, file: string, line: number): string | undefined {
  try { return splitLines(fs.readFileSync(path.join(project.root, file), 'utf8'))[line - 1]; } catch { return undefined; }
}

// ---------------- 프로세스 ----------------

export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => { /* 이미 끝났을 수 있다 */ });
  } else {
    try { child.kill('SIGTERM'); } catch { /* 무시 */ }
  }
}

interface RunOpts { cwd: string; stdin: string; timeoutMs: number; onLine?: (line: string) => void; onStderr?: (text: string) => void; onSpawn?: (c: ChildProcess) => void }

function runProcess(cmd: Command, args: string[], o: RunOpts): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(cmd.file, [...cmd.prefix, ...args], { cwd: o.cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    } catch (e) { reject(e); return; }
    o.onSpawn?.(child);
    let stdout = ''; let stderr = ''; let buf = ''; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, o.timeoutMs);
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => {
      stdout += d;
      if (!o.onLine) return;
      buf += d;
      let k: number;
      while ((k = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, k).replace(/\r$/u, ''); buf = buf.slice(k + 1); if (line.trim()) o.onLine(line); }
    });
    child.stderr!.on('data', (d: string) => { stderr += d; o.onStderr?.(d); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (o.onLine && buf.trim()) o.onLine(buf);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin!.on('error', () => { /* 프로세스가 먼저 끝나면 EPIPE */ });
    child.stdin!.end(Buffer.from(o.stdin, 'utf8'));
  });
}

// ---------------- 작업 보관 ----------------

interface Entry { job: Job; child?: ChildProcess; listeners: Set<(e: JobEvent | null) => void>; cancelled: boolean }

const jobs = new Map<string, Entry>();
const runningByRoot = new Map<string, string>();

/** 시험에서 가짜 claude/codex 를 끼울 수 있게 */
export const runnerDeps: { resolve: (id: AgentId) => Command | undefined; now: () => Date } = {
  resolve: (id) => resolveCommand(id),
  now: () => new Date(),
};

function rootKey(root: string) { return path.resolve(root).toLowerCase(); }

function newJobId() { return `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; }

export function getJob(id: string): Job {
  const e = jobs.get(id);
  if (!e) throw new JobError(404, `작업 ${id} 이 없습니다. 서버를 다시 켰으면 사라집니다.`);
  return e.job;
}

/** 진행 줄 구독. 끝나면 null 이 한 번 온다 */
export function subscribeJob(id: string, fn: (e: JobEvent | null) => void): () => void {
  const e = jobs.get(id);
  if (!e) throw new JobError(404, `작업 ${id} 이 없습니다.`);
  e.listeners.add(fn);
  return () => e.listeners.delete(fn);
}

function emit(e: Entry, level: JobEvent['level'], text: string) {
  const ev: JobEvent = { at: runnerDeps.now().toISOString(), level, text };
  e.job.events.push(ev);
  for (const l of e.listeners) l(ev);
}

function finish(e: Entry, state: Job['state'], error?: string) {
  if (e.job.state !== 'running') return;
  e.job.state = e.cancelled ? 'cancelled' : state;
  if (error && !e.cancelled) e.job.error = error;
  e.job.endedAt = runnerDeps.now().toISOString();
  if (runningByRoot.get(rootKey(e.job.root)) === e.job.id) runningByRoot.delete(rootKey(e.job.root));
  for (const l of e.listeners) l(null);
  e.listeners.clear();
  // 오래된 작업 정리
  if (jobs.size > KEEP_JOBS) for (const [id, x] of jobs) { if (jobs.size <= KEEP_JOBS) break; if (x.job.state !== 'running') jobs.delete(id); }
}

export function cancelJob(id: string): Job {
  const e = jobs.get(id);
  if (!e) throw new JobError(404, `작업 ${id} 이 없습니다.`);
  if (e.job.state === 'running') {
    e.cancelled = true;
    emit(e, 'info', '취소하는 중');
    if (e.child) killTree(e.child); else finish(e, 'cancelled');
  }
  return e.job;
}

/** 앞 작업의 세션 id(같은 에이전트·같은 프로젝트일 때만) */
function resumeSession(resumeJob: string | undefined, agent: AgentId, root: string): string | undefined {
  if (!resumeJob) return undefined;
  const prev = getJob(resumeJob);
  if (prev.agent !== agent || rootKey(prev.root) !== rootKey(root)) throw new JobError(400, '이어 물을 작업이 다른 에이전트이거나 다른 프로젝트입니다.');
  if (!prev.sessionId) throw new JobError(400, '앞 작업에 이어 갈 세션이 없습니다.');
  return prev.sessionId;
}

export interface StartRequest { root: string; agent: AgentId; noteIds: string[]; extra?: string; resumeJob?: string }

export function startJob(kind: JobKind, req: StartRequest, opts: { timeoutMs?: number } = {}): Job {
  if (req.agent !== 'claude' && req.agent !== 'codex') throw new JobError(400, `모르는 에이전트: ${String(req.agent)}`);
  if (!Array.isArray(req.noteIds) || !req.noteIds.length) throw new JobError(400, '보낼 메모를 고르세요.');
  const root = path.resolve(req.root);
  const running = runningByRoot.get(rootKey(root));
  if (running && jobs.get(running)?.job.state === 'running') throw new JobError(409, '이 프로젝트에서 AI 작업이 이미 돌고 있습니다. 끝나거나 취소한 뒤 다시 보내세요.');
  const cmd = runnerDeps.resolve(req.agent);
  if (!cmd) throw new JobError(424, `${req.agent} 를 찾지 못했습니다. 복사 단추로 지시문을 붙여 넣어 쓰세요.`);
  const sessionId = resumeSession(req.resumeJob, req.agent, root);
  const project = loadProject(root);
  const ctx = buildContext(root, req.noteIds.map(String), project);
  if (!ctx.items.length) throw new JobError(400, `보낼 수 있는 메모가 없습니다. ${ctx.skipped.map((s) => `${s.noteId}: ${s.reason}`).join(' / ')}`);

  const job: Job = {
    id: newJobId(), kind, agent: req.agent, root, noteIds: ctx.items.map((i) => i.note.id), state: 'running',
    startedAt: runnerDeps.now().toISOString(), events: [], ...(sessionId ? { sessionId } : {}),
  };
  const entry: Entry = { job, listeners: new Set(), cancelled: false };
  jobs.set(job.id, entry);
  runningByRoot.set(rootKey(root), job.id);
  for (const s of ctx.skipped) emit(entry, 'error', `메모 ${s.noteId} 는 빼고 보냅니다: ${s.reason}`);

  const timeoutMs = opts.timeoutMs ?? (kind === 'suggest' ? SUGGEST_TIMEOUT_MS : TASK_TIMEOUT_MS);
  const run = kind === 'suggest' ? runSuggest : runTask;
  run(entry, cmd, ctx, req.extra, sessionId, timeoutMs)
    .then(() => finish(entry, 'done'))
    .catch((err: Error) => { if (!entry.cancelled) emit(entry, 'error', err.message); finish(entry, 'failed', err.message); });
  return job;
}

function modelFor(project: Project, agent: AgentId): string | undefined {
  if (agent === 'claude') return project.config.AI?.모델 || 'sonnet';
  return project.config.AI?.codex모델 || codexUserModel();
}

async function withTemp<T>(f: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-studio-ai-'));
  try { return await f(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function checkExit(e: Entry, r: { code: number | null; stderr: string; timedOut: boolean }, timeoutMs: number) {
  if (e.cancelled) throw new Error('취소했습니다.');
  if (r.timedOut) throw new Error(`시간 제한(${Math.round(timeoutMs / 60000)}분)을 넘어 멈췄습니다.`);
  if (r.stderr.trim()) emit(e, 'raw', r.stderr.trim().slice(0, 4000));
}

async function runAgent(e: Entry, cmd: Command, ctx: BuiltContext, kind: JobKind, system: string, user: string, sessionId: string | undefined, timeoutMs: number): Promise<AgentOutcome> {
  const root = ctx.project.root;
  const agent = e.job.agent;
  const model = modelFor(ctx.project, agent);
  emit(e, 'info', `${agent}${model ? ` (${model})` : ''} 에 메모 ${ctx.items.length}개를 보냅니다${sessionId ? ' · 앞 대화에 이어서' : ''}`);
  return withTemp(async (tmp) => {
    const onSpawn = (c: ChildProcess) => { e.child = c; if (e.cancelled) killTree(c); };
    if (agent === 'claude') {
      const spFile = path.join(tmp, 'system.txt');
      fs.writeFileSync(spFile, system, 'utf8');
      const schema = kind === 'suggest' ? SUGGEST_SCHEMA : TASK_SCHEMA;
      const o = { systemPromptFile: spFile, schema, model: model ?? 'sonnet', resume: sessionId };
      if (kind === 'suggest') {
        const r = await runProcess(cmd, claudeSuggestArgs(o), { cwd: root, stdin: user, timeoutMs, onSpawn });
        checkExit(e, r, timeoutMs);
        emit(e, 'raw', r.stdout.slice(0, 20000));
        return parseClaudeJson(r.stdout);
      }
      let final: AgentOutcome | undefined;
      const r = await runProcess(cmd, claudeTaskArgs(o), {
        cwd: root, stdin: user, timeoutMs, onSpawn,
        onLine: (line) => {
          emit(e, 'raw', line.slice(0, 4000));
          const s = claudeStreamStep(line, root);
          if (s.sessionId) e.job.sessionId = s.sessionId;
          for (const i of s.info ?? []) emit(e, 'info', i);
          if (s.final) final = s.final;
        },
      });
      checkExit(e, r, timeoutMs);
      return final ?? { isError: true, error: `claude 가 결과 없이 끝났습니다(종료 코드 ${r.code}).` };
    }
    // codex: 지시문을 앞에 붙여 stdin 으로
    const schemaFile = path.join(tmp, 'schema.json');
    fs.writeFileSync(schemaFile, JSON.stringify(kind === 'suggest' ? SUGGEST_SCHEMA : TASK_SCHEMA), 'utf8');
    const args = codexArgs({ root, schemaFile, sandbox: kind === 'suggest' ? 'read-only' : 'workspace-write', model, resume: sessionId });
    const r = await runProcess(cmd, args, {
      cwd: root, stdin: `${system}\n\n---\n\n${user}`, timeoutMs, onSpawn,
      onLine: (line) => {
        emit(e, 'raw', line.slice(0, 4000));
        const s = codexStreamStep(line, root);
        if (s.sessionId) e.job.sessionId = s.sessionId;
        for (const i of s.info ?? []) emit(e, 'info', i);
        if (s.error) emit(e, 'error', s.error);
      },
    });
    checkExit(e, r, timeoutMs);
    const out = parseCodexOutput(r.stdout);
    if (out.isError && r.code !== 0 && !out.error) out.error = `codex 종료 코드 ${r.code}`;
    return out;
  });
}

function report(e: Entry, out: AgentOutcome) {
  if (out.sessionId) e.job.sessionId = out.sessionId;
  // codex 는 토큰 수를 진행 중에 이미 보였다
  const bits = [e.job.agent === 'codex' ? undefined : out.usage, out.costUsd !== undefined ? `$${out.costUsd.toFixed(4)}` : undefined].filter(Boolean);
  if (bits.length) emit(e, 'info', `사용량: ${bits.join(' · ')}`);
}

async function runSuggest(e: Entry, cmd: Command, ctx: BuiltContext, extra: string | undefined, sessionId: string | undefined, timeoutMs: number) {
  const out = await runAgent(e, cmd, ctx, 'suggest', suggestSystemPrompt(), suggestUserPrompt(ctx, extra, !!sessionId), sessionId, timeoutMs);
  report(e, out);
  if (out.isError) throw new Error(out.error ?? 'AI 가 오류를 냈습니다.');
  e.job.suggestions = toSuggestions(ctx, out.structured);
  const n = e.job.suggestions.reduce((a, s) => a + s.candidates.length, 0);
  emit(e, 'info', `후보 ${n}개를 받았습니다`);
}

function hhmm(d: Date) { return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }

async function runTask(e: Entry, cmd: Command, ctx: BuiltContext, extra: string | undefined, sessionId: string | undefined, timeoutMs: number) {
  const root = ctx.project.root;
  const version = saveVersion(ctx.project, `AI 맡기기 전 ${hhmm(runnerDeps.now())}`);
  emit(e, 'info', `보내기 전 판을 저장했습니다: ${version.label}`);
  const before = snapshotEditable(root);
  const noteLines = new Map<string, Set<number>>();
  for (const it of ctx.items) { const s = noteLines.get(it.file) ?? new Set<number>(); s.add(it.line); noteLines.set(it.file, s); }
  const result: TaskResult = { versionId: version.id, changedFiles: [], outsideNotes: [], replies: [] };
  e.job.task = result;
  let out: AgentOutcome | undefined;
  try {
    out = await runAgent(e, cmd, ctx, 'task', taskSystemPrompt(), taskUserPrompt(ctx, extra, !!sessionId), sessionId, timeoutMs);
  } finally {
    // 실패·취소여도 무엇이 바뀌었는지는 남긴다(되돌리기용)
    Object.assign(result, computeChanges(before, snapshotEditable(root), noteLines));
    if (result.changedFiles.length) emit(e, 'info', `바뀐 파일: ${result.changedFiles.join(', ')}`);
    if (result.outsideNotes.length) emit(e, 'info', `메모와 상관없는 곳 ${result.outsideNotes.length}줄이 바뀌었습니다. 비교에서 확인하세요.`);
  }
  report(e, out);
  if (out.isError) throw new Error(out.error ?? 'AI 가 오류를 냈습니다.');
  const list = (out.structured as any)?.replies;
  const notesNow = readNotes(root, ctx.project.config).notes;
  const config = ctx.project.config;
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r.noteId !== 'string' || typeof r.text !== 'string' || !r.text.trim()) continue;
    let id: string;
    try { id = findNote(notesNow, r.noteId).id; } catch { emit(e, 'error', `보고에 모르는 메모 id: ${r.noteId}`); continue; }
    if (!e.job.noteIds.includes(id)) { emit(e, 'error', `보내지 않은 메모 ${id} 의 보고는 버립니다.`); continue; }
    try {
      applyNoteOp(root, config, { op: 'reply', id, text: r.text.trim(), author: '에이전트' });
      applyNoteOp(root, config, { op: 'status', id, status: '반영됨' });
      result.replies.push({ noteId: id, text: r.text.trim() });
    } catch (err) { emit(e, 'error', `메모 ${id} 에 답을 달지 못했습니다: ${(err as Error).message}`); }
  }
  emit(e, 'info', `메모 ${result.replies.length}개에 답을 달고 반영됨으로 바꿨습니다 (${notesRelPath(config)})`);
}

/** 시험용: 보관한 작업 비우기 */
export function _resetJobs() { jobs.clear(); runningByRoot.clear(); }

