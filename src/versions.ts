// 판(스냅숏) 저장과 변경 비교.
// 판은 지우지 않는다. 새 판을 만들고, 그중 하나를 '기준판'으로 정해 지금 원고와 비교한다.

import fs from 'node:fs';
import path from 'node:path';
import { listYarnFiles, loadCharacters, rel, type Project } from './project.js';
import { parseYarn } from './yarn/parse.js';
import type { YarnFile } from './yarn/ast.js';

export interface VersionInfo { id: string; label: string; createdAt: string; files: string[] }

const BASELINE = '기준판.txt';

function storeDir(project: Project) {
  return path.resolve(project.root, project.config.판보관 ?? '.story-studio/판');
}

/** 판에 넣을 파일: 대사(.yarn)와 인물 카드(md) */
function trackedFiles(project: Project): string[] {
  const out = listYarnFiles(project.root, project.config).map((f) => rel(project.root, f));
  if (project.config.인물) {
    const dir = path.resolve(project.root, project.config.인물);
    if (fs.existsSync(dir)) for (const f of walk(dir)) if (f.endsWith('.md')) out.push(rel(project.root, f));
  }
  return out.sort();
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name.startsWith('.') ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

function stamp(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function saveVersion(project: Project, label = ''): VersionInfo {
  const now = new Date();
  const safe = label.replace(/[\\/:*?"<>|]/gu, '').trim().slice(0, 40);
  const id = safe ? `${stamp(now)}_${safe.replace(/\s+/gu, '-')}` : stamp(now);
  const dir = path.join(storeDir(project), id);
  if (fs.existsSync(dir)) throw new Error(`같은 이름의 판이 이미 있습니다: ${id}`);
  // 프로젝트 밖 파일(설정에 .. 가 든 경우)은 판에 넣지 않는다
  const files = trackedFiles(project).filter((f) => !f.startsWith('../') && !path.isAbsolute(f));
  for (const f of files) {
    const to = path.join(dir, 'files', f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(project.root, f), to);
  }
  const info: VersionInfo = { id, label, createdAt: now.toISOString(), files };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(info, null, 2), 'utf8');
  return info;
}

/** 판에 들어 있는 파일 하나의 내용. 판이나 파일이 없으면 undefined */
export function readVersionFile(project: Project, id: string, file: string): string | undefined {
  const v = listVersions(project).find((x) => x.id === id);
  if (!v || !v.files.includes(file)) return undefined;
  const abs = path.join(storeDir(project), id, 'files', file);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : undefined;
}

export function listVersions(project: Project): VersionInfo[] {
  const dir = storeDir(project);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'manifest.json')))
    .map((e) => JSON.parse(fs.readFileSync(path.join(dir, e.name, 'manifest.json'), 'utf8')) as VersionInfo)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getBaseline(project: Project): string | undefined {
  const f = path.join(storeDir(project), BASELINE);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() || undefined : undefined;
}

export function setBaseline(project: Project, id: string) {
  if (!listVersions(project).some((v) => v.id === id)) throw new Error(`없는 판입니다: ${id}`);
  fs.mkdirSync(storeDir(project), { recursive: true });
  fs.writeFileSync(path.join(storeDir(project), BASELINE), id + '\n', 'utf8');
}

// ---- 비교 ----

export type LineOp = { op: 'same' | 'add' | 'del'; text: string; oldLine?: number; newLine?: number };

export interface NodeDiff {
  title: string;
  status: 'added' | 'removed' | 'changed' | 'moved';
  file: string;
  oldFile?: string;
  ops: LineOp[];
}

export interface FileDiff { file: string; status: 'added' | 'removed' | 'changed'; ops: LineOp[] }

export interface DiffResult {
  from: string;
  to: string;
  nodes: NodeDiff[];
  /** 인물 카드 등 대사 아닌 파일 */
  otherFiles: FileDiff[];
  added: number;
  removed: number;
}

interface Side { yarn: YarnFile[]; other: Map<string, string> }

function readSide(root: string, files: string[]): Side {
  const yarn: YarnFile[] = [];
  const other = new Map<string, string>();
  for (const f of files) {
    const abs = path.join(root, f);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    if (f.endsWith('.yarn')) yarn.push(parseYarn(src, f)); else other.set(f, src);
  }
  return { yarn, other };
}

function currentSide(project: Project): Side {
  return readSide(project.root, trackedFiles(project));
}

function versionSide(project: Project, id: string): Side {
  const v = listVersions(project).find((x) => x.id === id);
  if (!v) throw new Error(`없는 판입니다: ${id}`);
  return readSide(path.join(storeDir(project), id, 'files'), v.files);
}

/** from 판과 to 판(생략하면 지금 원고)을 노드 단위로 비교한다. */
export function diffVersions(project: Project, fromId: string, toId?: string): DiffResult {
  const a = versionSide(project, fromId);
  const b = toId ? versionSide(project, toId) : currentSide(project);
  // 같은 제목(when: 노드 묶음)은 나온 순서로 "제목 (2)" 처럼 구분하고, 머리글 줄도 함께 비교한다
  const nodesOf = (s: Side) => {
    const m = new Map<string, { title: string; file: string; lines: string[]; nums: number[] }>();
    const seen = new Map<string, number>();
    for (const f of s.yarn) for (const n of f.nodes) {
      const k = (seen.get(n.title) ?? 0) + 1;
      seen.set(n.title, k);
      const key = k > 1 ? `${n.title} (${k})` : n.title;
      const head = n.headers.map((h) => ({ text: `${h.key}: ${h.value}`, line: h.line }));
      m.set(key, {
        title: key, file: f.path,
        lines: [...head.map((h) => h.text), ...n.bodyLines],
        nums: [...head.map((h) => h.line), ...n.bodyLines.map((_, i) => n.bodyStart + i)],
      });
    }
    return m;
  };
  const na = nodesOf(a);
  const nb = nodesOf(b);
  const nodes: NodeDiff[] = [];
  let added = 0;
  let removed = 0;
  const order = [...new Set([...nb.keys(), ...na.keys()])];
  for (const title of order) {
    const x = na.get(title);
    const y = nb.get(title);
    if (x && y) {
      const ops = diffLines(x.lines, y.lines, x.nums, y.nums);
      const changed = ops.some((o) => o.op !== 'same');
      if (!changed && x.file === y.file) continue;
      nodes.push({ title, status: changed ? 'changed' : 'moved', file: y.file, oldFile: x.file !== y.file ? x.file : undefined, ops });
    } else if (y) {
      nodes.push({ title, status: 'added', file: y.file, ops: y.lines.map((t, k) => ({ op: 'add', text: t, newLine: y.nums[k] })) });
    } else if (x) {
      nodes.push({ title, status: 'removed', file: x.file, ops: x.lines.map((t, k) => ({ op: 'del', text: t, oldLine: x.nums[k] })) });
    }
  }
  const otherFiles: FileDiff[] = [];
  for (const f of [...new Set([...b.other.keys(), ...a.other.keys()])].sort()) {
    const x = a.other.get(f);
    const y = b.other.get(f);
    const xs = x?.split(/\r\n|\r|\n/u) ?? [];
    const ys = y?.split(/\r\n|\r|\n/u) ?? [];
    const ops = diffLines(xs, ys, 1, 1);
    if (x !== undefined && y !== undefined && !ops.some((o) => o.op !== 'same')) continue;
    otherFiles.push({ file: f, status: x === undefined ? 'added' : y === undefined ? 'removed' : 'changed', ops });
  }
  for (const d of [...nodes, ...otherFiles]) for (const o of d.ops) {
    if (o.op === 'add') added++; else if (o.op === 'del') removed++;
  }
  return { from: fromId, to: toId ?? '지금 원고', nodes, otherFiles, added, removed };
}

/** 최장 공통 부분열로 줄 단위 비교 (노드 하나는 길어야 수백 줄이라 O(nm) 로 충분) */
export function diffLines(a: string[], b: string[], aStart: number | number[] = 1, bStart: number | number[] = 1): LineOp[] {
  const an = (i: number) => (Array.isArray(aStart) ? aStart[i] : aStart + i);
  const bn = (j: number) => (Array.isArray(bStart) ? bStart[j] : bStart + j);
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  }
  const ops: LineOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ op: 'same', text: a[i]!, oldLine: an(i), newLine: bn(j) }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { ops.push({ op: 'del', text: a[i]!, oldLine: an(i) }); i++; }
    else { ops.push({ op: 'add', text: b[j]!, newLine: bn(j) }); j++; }
  }
  while (i < n) { ops.push({ op: 'del', text: a[i]!, oldLine: an(i) }); i++; }
  while (j < m) { ops.push({ op: 'add', text: b[j]!, newLine: bn(j) }); j++; }
  return ops;
}

export { loadCharacters };
