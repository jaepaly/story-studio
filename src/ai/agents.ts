// claude·codex·orca 가 이 PC에 있는지, 앱이 쓰는 옵션을 지원하는 판인지 본다.
// 결과는 30초 동안 다시 쓴다(화면이 자주 물어도 프로세스를 매번 띄우지 않게).

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentId, AgentStatus, AiStatus } from './types.js';

/** 실제로 띄울 실행 파일과 그 앞에 붙일 인자(node 스크립트로 부를 때) */
export interface Command { file: string; prefix: string[] }

const IS_WIN = process.platform === 'win32';

/** PATH 에서 찾기. Windows 는 PATHEXT 확장자를 붙여 본다 */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', '.ps1', ''] : [''];
  for (const ext of exts) {
    for (const d of dirs) {
      const p = path.join(d, name + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* 없음 */ }
    }
  }
  return undefined;
}

/**
 * npm 으로 설치한 명령(.cmd/.ps1)은 셸을 거쳐야 해서 인자 이스케이프가 위험하다.
 * 같은 폴더의 node_modules 안 스크립트를 찾아 node 로 바로 부른다.
 */
function viaNodeScript(found: string, pkgScript: string): Command | undefined {
  const dir = path.dirname(found);
  const script = path.join(dir, 'node_modules', ...pkgScript.split('/'));
  if (!fs.existsSync(script)) return undefined;
  const localNode = path.join(dir, IS_WIN ? 'node.exe' : 'node');
  return { file: fs.existsSync(localNode) ? localNode : process.execPath, prefix: [script] };
}

export function resolveCommand(id: AgentId | 'orca', env: NodeJS.ProcessEnv = process.env): Command | undefined {
  if (id === 'claude') {
    const local = path.join(os.homedir(), '.local', 'bin', IS_WIN ? 'claude.exe' : 'claude');
    if (fs.existsSync(local)) return { file: local, prefix: [] };
    const p = findOnPath('claude', env);
    if (!p) return undefined;
    if (/\.(cmd|bat|ps1)$/iu.test(p)) return viaNodeScript(p, '@anthropic-ai/claude-code/cli.js');
    return { file: p, prefix: [] };
  }
  if (id === 'codex') {
    const p = findOnPath('codex', env);
    if (!p) return undefined;
    if (/\.(cmd|bat|ps1)$/iu.test(p) || (IS_WIN && path.extname(p) === '')) return viaNodeScript(p, '@openai/codex/bin/codex.js');
    return { file: p, prefix: [] };
  }
  const p = findOnPath('orca', env);
  if (!p) return undefined;
  if (IS_WIN && !/\.exe$/iu.test(p)) {
    const exe = path.join(path.dirname(p), 'orca.exe');
    return fs.existsSync(exe) ? { file: exe, prefix: [] } : undefined;
  }
  return { file: p, prefix: [] };
}

/** 짧은 명령을 돌려 stdout+stderr 를 받는다(셸 없이) */
export type ExecText = (cmd: Command, args: string[], timeoutMs: number) => Promise<{ ok: boolean; out: string }>;

export const execText: ExecText = (cmd, args, timeoutMs) => new Promise((resolve) => {
  execFile(cmd.file, [...cmd.prefix, ...args], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ ok: !err, out: `${stdout ?? ''}\n${stderr ?? ''}` });
  });
});

/** 앱이 쓰는 옵션. --help 에 이것이 모두 보여야 쓸 수 있는 판으로 본다 */
export const REQUIRED_FLAGS: Record<AgentId, { help: string[]; flags: string[] }> = {
  claude: {
    help: ['--help'],
    flags: ['--output-format', '--tools', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', '--system-prompt', '--json-schema', '--permission-mode', '--allowedTools', '--resume'],
  },
  codex: {
    help: ['exec', '--help'],
    flags: ['--output-schema', '--json', '--sandbox', '--skip-git-repo-check', '--ignore-user-config', '--cd'],
  },
};

export function missingFlags(id: AgentId, helpText: string): string[] {
  return REQUIRED_FLAGS[id].flags.filter((f) => !helpText.includes(f));
}

function firstVersion(text: string): string | undefined {
  return /\d+\.\d+\.\d+[\w.-]*/u.exec(text)?.[0];
}

async function agentStatus(id: AgentId, exec: ExecText): Promise<AgentStatus> {
  const cmd = resolveCommand(id);
  if (!cmd) return { id, installed: false, usable: false, problem: `${id} 를 찾지 못했습니다. 설치하면 바로 쓸 수 있습니다.` };
  const [ver, help] = await Promise.all([exec(cmd, ['--version'], 15_000), exec(cmd, REQUIRED_FLAGS[id].help, 15_000)]);
  const version = firstVersion(ver.out);
  if (!ver.ok && !version) return { id, installed: true, usable: false, problem: `${id} --version 이 실패했습니다: ${ver.out.trim().slice(0, 200)}` };
  const miss = missingFlags(id, help.out);
  if (miss.length) return { id, installed: true, version, usable: false, problem: `이 판에는 ${miss.join(', ')} 옵션이 없습니다. ${id} 를 새 판으로 올려 주세요.` };
  return { id, installed: true, version, usable: true };
}

async function orcaStatus(exec: ExecText): Promise<AiStatus['orca']> {
  const cmd = resolveCommand('orca');
  if (!cmd) return { installed: false };
  const [ver, help] = await Promise.all([exec(cmd, ['--version'], 15_000), exec(cmd, ['agent', 'launch', '--help'], 15_000)]);
  const version = firstVersion(ver.out);
  const ok = help.out.includes('--worktree') && help.out.includes('--prompt');
  return ok ? { installed: true, version } : { installed: false, version };
}

let cache: { at: number; value: Promise<AiStatus> } | undefined;
const CACHE_MS = 30_000;

export function getAiStatus(opts: { fresh?: boolean; exec?: ExecText } = {}): Promise<AiStatus> {
  if (!opts.fresh && !opts.exec && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const exec = opts.exec ?? execText;
  const value = (async () => ({
    agents: await Promise.all((['claude', 'codex'] as const).map((id) => agentStatus(id, exec))),
    orca: await orcaStatus(exec),
  }))();
  if (!opts.exec) {
    cache = { at: Date.now(), value };
    value.catch(() => { cache = undefined; });
  }
  return value;
}
