// 노드 이름 바꾸기. 파일 내용(글)만 받아 바꾼 글을 돌려주는 순수 함수라서 화면·시험 양쪽에서 쓴다.
// 바꾸는 곳: 노드의 title: 줄, <<jump 이름>>, <<detour 이름>>, visited("이름"), visited_count("이름"),
// 그리고 story-studio.json 의 "시작노드".

import { ID_RE } from './yarn/parse.js';

/** 노드 제목으로 쓸 수 있는지 본다. 쓸 수 있으면 undefined, 아니면 쉬운 말로 된 까닭. */
export function checkNodeTitle(title: string, existing: Iterable<string> = [], current?: string): string | undefined {
  const t = title.trim();
  if (!t) return '이름을 적어 주세요.';
  if (/\s/u.test(t)) return '띄어쓰기는 쓸 수 없습니다. 띄울 자리에는 _ 를 씁니다 (예: 여는_장면).';
  if (/^\p{N}/u.test(t)) return '숫자로 시작할 수 없습니다. 앞에 글자를 붙여 주세요 (예: 판72).';
  if (!ID_RE.test(t)) return '글자·숫자·_ 만 쓸 수 있습니다. 기호(. - ! ? 등)는 뺍니다.';
  if (t !== current) for (const e of existing) if (e === t) return `"${t}" 노드가 이미 있습니다.`;
  return undefined;
}

export interface RenameSource {
  path: string;
  /** 줄바꿈을 \n 으로 맞춘 글 */
  content: string;
}

export interface RenameChange {
  path: string;
  /** 1부터 센다 */
  line: number;
  before: string;
  after: string;
}

export interface RenamePlan {
  changes: RenameChange[];
  /** 바뀌는 파일만, 바뀐 글 전체 */
  files: { path: string; content: string }[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** .yarn 글 하나에서 노드 이름을 바꾼다. 바뀐 줄 목록과 새 글을 돌려준다. */
export function renameInYarn(content: string, from: string, to: string): { content: string; changed: { line: number; before: string; after: string }[] } {
  const lines = content.split('\n');
  const f = escapeRe(from);
  const titleRe = new RegExp(`^(\\s*title\\s*:\\s*)${f}(\\s*(?://.*)?)$`, 'u');
  // 제목 바로 뒤가 식별자 글자면 다른 이름(판72 와 판72_본밤)이므로 >> 나 공백이 와야 한다
  const jumpRe = new RegExp(`(<<\\s*(?:jump|detour)\\s+)${f}(?=\\s*>>)`, 'gu');
  const visitedRe = new RegExp(`(\\b(?:visited|visited_count)\\s*\\(\\s*")${f}("\\s*\\))`, 'gu');
  const changed: { line: number; before: string; after: string }[] = [];
  let inBody = false;
  for (let i = 0; i < lines.length; i++) {
    const before = lines[i]!;
    const trimmed = before.trim();
    let after = before;
    if (!inBody) {
      if (trimmed === '---') inBody = true;
      else after = before.replace(titleRe, (_m, a: string, b: string) => `${a}${to}${b}`);
    } else if (trimmed === '===') {
      inBody = false;
    } else {
      after = before
        .replace(jumpRe, (_m, a: string) => `${a}${to}`)
        .replace(visitedRe, (_m, a: string, b: string) => `${a}${to}${b}`);
    }
    if (after !== before) {
      lines[i] = after;
      changed.push({ line: i + 1, before, after });
    }
  }
  return { content: lines.join('\n'), changed };
}

/** story-studio.json 의 "시작노드" 배열 안에 든 이름만 바꾼다(나머지 글 모양은 그대로). */
export function renameInConfig(content: string, from: string, to: string): { content: string; changed: { line: number; before: string; after: string }[] } {
  const m = /"시작노드"\s*:\s*\[[^\]]*\]/u.exec(content);
  if (!m) return { content, changed: [] };
  const quoted = JSON.stringify(from);
  const replaced = m[0].split(quoted).join(JSON.stringify(to));
  if (replaced === m[0]) return { content, changed: [] };
  const next = content.slice(0, m.index) + replaced + content.slice(m.index + m[0].length);
  const a = content.split('\n');
  const b = next.split('\n');
  const changed: { line: number; before: string; after: string }[] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) changed.push({ line: i + 1, before: a[i]!, after: b[i]! });
  return { content: next, changed };
}

/** 프로젝트 전체에서 이름 바꾸기 계획을 세운다. 파일은 .yarn 과 story-studio.json 을 받는다. */
export function planRename(sources: RenameSource[], from: string, to: string): RenamePlan {
  const changes: RenameChange[] = [];
  const files: { path: string; content: string }[] = [];
  if (from === to) return { changes, files };
  for (const s of sources) {
    const r = s.path.endsWith('.yarn') ? renameInYarn(s.content, from, to)
      : s.path.split('/').pop() === 'story-studio.json' ? renameInConfig(s.content, from, to)
      : undefined;
    if (!r || !r.changed.length) continue;
    files.push({ path: s.path, content: r.content });
    for (const c of r.changed) changes.push({ path: s.path, ...c });
  }
  return { changes, files };
}

/** 비슷한 이름 찾기용 편집 거리(글자 단위) */
export function editDistance(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[y.length]!;
}

/** name 과 비슷한 이름을 가까운 순으로 몇 개 고른다. */
export function similarNames(name: string, candidates: Iterable<string>, limit = 3): string[] {
  const n = name.toLowerCase();
  const scored: { c: string; d: number }[] = [];
  for (const c of new Set(candidates)) {
    if (c === name) continue;
    const cl = c.toLowerCase();
    const d = editDistance(n, cl);
    const contains = cl.includes(n) || n.includes(cl);
    const max = Math.max(2, Math.floor(Math.max([...n].length, [...cl].length) / 3));
    if (d <= max || contains) scored.push({ c, d: contains ? Math.min(d, 1) : d });
  }
  return scored.sort((p, q) => p.d - q.d || p.c.localeCompare(q.c)).slice(0, limit).map((s) => s.c);
}
