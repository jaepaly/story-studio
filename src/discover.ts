// 이 PC에서 story-studio.json 이 있는 폴더(프로젝트)를 찾고, Windows 폴더 고르기 창을 띄운다.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_NAME } from './project.js';

export interface FoundProject { root: string; 이름: string; 견본: boolean }

/** 들어가 보지 않을 폴더 (시스템·도구·빌드 결과) */
const SKIP = new Set([
  'node_modules', '.git', '.svn', 'appdata', 'windows', 'program files', 'program files (x86)', 'programdata',
  '$recycle.bin', 'system volume information', 'recovery', 'perflogs', 'msocache', 'intel', 'amd', 'nvidia',
  '.story-studio', 'library', 'temp', 'obj', 'packages', '.vs', '.vscode', '.idea', '.cache', '.npm', '.nuget',
  'dist', 'build', 'out', 'logs', 'packagecache', 'unity', 'android', '.gradle', 'go', 'scoop',
]);

function readName(root: string): string {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, CONFIG_NAME), 'utf8')) as { 이름?: unknown };
    if (typeof cfg.이름 === 'string' && cfg.이름.trim()) return cfg.이름;
  } catch { /* 이름 없는 설정 */ }
  return path.basename(root);
}

/** 찾기 시작할 곳: 모든 고정 드라이브의 맨 위, 사용자 폴더, 바탕 화면·문서(OneDrive 포함) */
function defaultStarts(): { dir: string; depth: number }[] {
  const home = os.homedir();
  const out: { dir: string; depth: number }[] = [{ dir: home, depth: 5 }];
  if (process.platform === 'win32') {
    for (const d of 'CDEFGH') {
      const root = `${d}:\\`;
      if (fs.existsSync(root)) out.push({ dir: root, depth: 3 });
    }
  } else {
    out.push({ dir: '/', depth: 2 });
  }
  for (const sub of ['Desktop', 'Documents', 'OneDrive', path.join('OneDrive', '바탕 화면'), path.join('OneDrive', '문서')]) {
    const p = path.join(home, sub);
    if (fs.existsSync(p)) out.push({ dir: p, depth: 5 });
  }
  return out;
}

/**
 * 폴더를 넓이 우선으로 훑어 story-studio.json 이 있는 곳을 모은다.
 * 링크·정션은 따라가지 않고(돌고 도는 것 방지), 정해진 수·시간을 넘으면 멈춘다.
 */
export async function findProjects(opts: { starts?: { dir: string; depth: number }[]; maxDirs?: number; timeMs?: number } = {}): Promise<FoundProject[]> {
  const starts = opts.starts ?? defaultStarts();
  const maxDirs = opts.maxDirs ?? 40000;
  const deadline = Date.now() + (opts.timeMs ?? 6000);
  const found = new Map<string, FoundProject>();
  const seen = new Set<string>();
  const queue: { dir: string; left: number }[] = starts.map((s) => ({ dir: path.resolve(s.dir), left: s.depth }));
  let visited = 0;
  while (queue.length && visited < maxDirs && Date.now() < deadline) {
    const { dir, left } = queue.shift()!;
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    visited++;
    let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    if (entries.some((e) => e.isFile() && e.name === CONFIG_NAME)) {
      const toolExample = /[\\/]story-studio[\\/]examples[\\/]/iu.test(dir + path.sep);
      found.set(key, { root: dir, 이름: readName(dir), 견본: toolExample });
    }
    if (left <= 0) continue;
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const n = e.name.toLowerCase();
      if (SKIP.has(n) || n.startsWith('.') || n.startsWith('$')) continue;
      queue.push({ dir: path.join(dir, e.name), left: left - 1 });
    }
  }
  return [...found.values()].sort((a, b) => Number(a.견본) - Number(b.견본) || a.이름.localeCompare(b.이름, 'ko'));
}

/** Windows 폴더 고르기 창을 띄우고 고른 경로를 돌려준다. 취소하면 undefined. */
export function pickFolder(title: string, initial?: string): Promise<string | undefined> {
  if (process.platform !== 'win32') return Promise.reject(new Error('폴더 고르기 창은 Windows 에서만 됩니다.'));
  const esc = (s: string) => s.replace(/'/gu, "''");
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
    `$f.Description = '${esc(title)}'`,
    '$f.ShowNewFolderButton = $true',
    initial && fs.existsSync(initial) ? `$f.SelectedPath = '${esc(initial)}'` : '',
    // 브라우저 뒤에 숨지 않게 맨 위 창을 주인으로 삼는다
    '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = "CenterScreen" }',
    // 콘솔을 숨기고 띄우면 Windows 가 이 프로세스의 "첫 창 보이기"를 숨김으로 바꾼다.
    // 보이지 않는 주인 창으로 그 한 번을 먼저 써 버려야 폴더 창이 보인다.
    '$owner.Show(); $owner.Activate()',
    "if ($f.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }",
    '$owner.Dispose()',
  ].filter(Boolean).join('; ');
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    p.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => {
      const picked = out.trim().split(/\r?\n/u).pop()?.trim();
      if (code !== 0 && !picked) reject(new Error(`폴더 고르기 창을 띄우지 못했습니다. ${err.trim().slice(0, 200)}`));
      else resolve(picked || undefined);
    });
  });
}
