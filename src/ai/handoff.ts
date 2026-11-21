// 이어 하기: Orca 탭(없으면 새 터미널 창)에 에이전트를 띄워 사람이 길게 주고받게 한다.
// 지시문은 길고 따옴표·줄바꿈이 섞여 명령줄로 넘기기 위험하므로, 프로젝트 밖 임시 파일에 쓰고
// "이 파일을 읽고 진행해" 라는 짧은 글만 넘긴다. 앞 작업 세션을 이어받을 방법이 없어 지금까지의 일을 글에 담는다.

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findOnPath, resolveCommand, type Command } from './agents.js';
import type { AgentId, HandoffResult } from './types.js';

export const HANDOFF_DIR = path.join(os.tmpdir(), 'story-studio-ai', 'handoff');
const HANDOFF_KEEP_MS = 3 * 24 * 3600_000;

/** 지시문 파일을 쓰고 경로를 돌려준다. 사흘 지난 것은 지운다(에이전트가 나중에 읽으므로 바로 지우지 않는다) */
export function writeHandoffFile(prompt: string, dir = HANDOFF_DIR, now = Date.now()): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    try { if (now - fs.statSync(p).mtimeMs > HANDOFF_KEEP_MS) fs.rmSync(p, { force: true }); } catch { /* 무시 */ }
  }
  const file = path.join(dir, `지시문-${new Date(now).toISOString().replace(/[:.]/gu, '-')}-${Math.random().toString(36).slice(2, 6)}.md`);
  fs.writeFileSync(file, prompt, 'utf8');
  return file;
}

export function shortPrompt(file: string): string {
  return `이 파일을 읽고 거기 적힌 대로 진행해 줘: ${file}`;
}

// ---------------- Orca ----------------

export interface OrcaRepo { path: string; kind?: string }

function normPath(p: string) { return path.resolve(p).replace(/[\\/]+$/u, '').toLowerCase(); }

/** 프로젝트 폴더가 Orca 에 등록된 폴더(같거나 그 아래)인지. 등록된 쪽 경로를 돌려준다 */
export function findOrcaRepo(repos: OrcaRepo[], root: string): OrcaRepo | undefined {
  const r = normPath(root);
  const hits = repos.filter((x) => { const p = normPath(x.path); return r === p || r.startsWith(p + path.sep); });
  return hits.sort((a, b) => b.path.length - a.path.length)[0];
}

export function orcaRepoAddArgs(root: string): string[] {
  const isGit = fs.existsSync(path.join(root, '.git'));
  return ['repo', 'add', '--path', root, '--kind', isGit ? 'git' : 'folder', '--json'];
}

export function orcaLaunchArgs(agent: AgentId, worktree: string, prompt: string): string[] {
  return ['agent', 'launch', '--agent', agent, '--worktree', `path:${worktree}`, '--prompt', prompt, '--focus', '--json'];
}

// ---------------- 새 터미널 창 ----------------

/** cmd 에서 특별한 뜻이 있는 글자. 이런 글자가 든 경로는 창 띄우기에 쓰지 않는다 */
const CMD_UNSAFE = /["%&|<>^!\r\n]/u;

export interface TerminalLaunch { file: string; args: string[]; verbatim: boolean }

/** wt.exe 가 있으면 그것으로, 없으면 cmd start 로 새 창. claude/codex 에 짧은 지시를 첫 글로 넘긴다 */
export function terminalLaunch(agent: AgentId, root: string, prompt: string, wt: string | undefined): TerminalLaunch {
  if (CMD_UNSAFE.test(root) || CMD_UNSAFE.test(prompt)) throw new Error('폴더나 지시문 경로에 창을 띄울 때 쓸 수 없는 글자(" % & | < > ^ !)가 있습니다.');
  if (wt) return { file: wt, args: ['-d', root, agent, prompt], verbatim: false };
  // cmd.exe 는 보통의 따옴표 규칙을 따르지 않으므로 명령줄을 직접 만든다
  const line = `/d /c start "" /D "${root}" cmd /k ${agent} "${prompt}"`;
  return { file: process.env.ComSpec || 'cmd.exe', args: [line], verbatim: true };
}

// ---------------- 실행 ----------------

function run(cmd: Command, args: string[], timeoutMs = 30_000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd.file, [...cmd.prefix, ...args], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout ?? ''}${stderr ? `\n${stderr}` : ''}`.trim() });
    });
  });
}

function parseJson(text: string): any {
  try { return JSON.parse(text); } catch { return undefined; }
}

export class NeedsOrcaRegister extends Error {
  constructor() { super('이 폴더가 Orca 에 등록돼 있지 않습니다.'); }
}

/** register: 등록 안 된 폴더를 어떻게 할지. 비우면 NeedsOrcaRegister 를 던져 사용자에게 묻게 한다 */
export async function launchHandoff(agent: AgentId, root: string, prompt: string, register?: 'yes' | 'no'): Promise<HandoffResult> {
  const orca = register === 'no' ? undefined : resolveCommand('orca');
  let orcaProblem = '';
  let list: { ok: boolean; out: string } | undefined;
  let repo: OrcaRepo | undefined;
  if (orca) {
    list = await run(orca, ['repo', 'list', '--json']);
    const repos: OrcaRepo[] = parseJson(list.out)?.result?.repos ?? [];
    repo = list.ok ? findOrcaRepo(repos, root) : undefined;
    if (list.ok && !repo && register !== 'yes') throw new NeedsOrcaRegister();
  }
  const file = writeHandoffFile(prompt);
  const short = shortPrompt(file);
  if (orca && list) {
    if (list.ok && !repo) {
      const add = await run(orca, orcaRepoAddArgs(root));
      if (add.ok) repo = { path: root };
      else orcaProblem = `Orca 에 폴더를 등록하지 못했습니다: ${add.out.slice(0, 200)}`;
    } else if (!list.ok) orcaProblem = `Orca 가 응답하지 않습니다: ${list.out.slice(0, 200)}`;
    if (repo) {
      const r = await run(orca, orcaLaunchArgs(agent, repo.path, short), 60_000);
      const j = parseJson(r.out);
      if (r.ok && j?.ok !== false) {
        const kind = j?.result?.outcome?.kind;
        return { via: 'orca', detail: `Orca 에 ${agent} 탭을 열었습니다${kind ? `(${kind})` : ''}. 지시문 파일: ${file}`, prompt };
      }
      orcaProblem = `Orca 로 띄우지 못했습니다: ${(j?.error?.message ?? r.out).slice(0, 200)}`;
    }
  }
  const wt = process.platform === 'win32' ? findOnPath('wt') : undefined;
  if (process.platform !== 'win32') throw new Error(`${orcaProblem || 'Orca 가 없습니다.'} 이 OS 에서는 새 창 띄우기를 지원하지 않습니다. 복사 단추를 쓰세요.`);
  const t = terminalLaunch(agent, root, short, wt);
  const child = spawn(t.file, t.args, { cwd: root, detached: true, stdio: 'ignore', windowsVerbatimArguments: t.verbatim, shell: false });
  child.on('error', () => { /* 창은 이미 떴거나 실패. 결과는 detail 로 알린다 */ });
  child.unref();
  return { via: 'terminal', detail: `${orcaProblem ? orcaProblem + ' ' : ''}새 ${wt ? 'Windows 터미널' : '명령'} 창에서 ${agent} 를 열었습니다. 지시문 파일: ${file}`, prompt };
}
