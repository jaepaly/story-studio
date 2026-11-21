// 흐름도에서 고치는 일을 글 변환으로 한다: 노드 위치, 새 노드, 선 잇기·지우기, 판 순서.
// 화면(web/src/Graph.tsx)에서도 가져다 쓰므로 node 모듈을 쓰지 않는다.
// 모든 함수는 글을 받아 새 글을 돌려준다. 고치는 줄 밖의 머리글·주석·빈 줄·줄바꿈 모양은 그대로 둔다.

import type { EdgeInfo, NodeSummary, SpokenLine } from '../summary.js';
import type { IfStmt, JumpStmt, Stmt, YarnFile, YarnNode } from './ast.js';
import { ID_RE, parseYarn, walk } from './parse.js';

// ---------------- 공통 ----------------

function splitText(text: string) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { lines: text.split(/\r?\n/u), eol };
}

function findNode(file: YarnFile, title: string): YarnNode {
  const n = file.nodes.find((x) => x.title === title);
  if (!n) throw new Error(`"${title}" 노드를 이 파일에서 찾지 못했습니다.`);
  return n;
}

const indentOf = (s: string) => /^[ \t]*/u.exec(s)![0];
const indentWidth = (s: string) => [...indentOf(s)].reduce((w, c) => w + (c === '\t' ? 4 : 1), 0);
const isBlank = (s: string) => s.trim() === '';

// ---------------- 흐름도용 요약 (서버 summary.ts 와 화면이 같이 쓴다) ----------------

/** 파일 하나의 노드 요약·연결·대사를 모은다 */
export function collectFile(f: YarnFile, nodes: NodeSummary[], edges: EdgeInfo[], lines: SpokenLine[]) {
  for (const n of f.nodes) {
    const speakers = new Set<string>();
    let lineCount = 0;
    const visit = (stmts: Stmt[], option?: string, condition?: string) => {
      for (const s of stmts) {
        switch (s.kind) {
          case 'line': case 'option': case 'lineGroup':
            lineCount++;
            if (s.speaker) speakers.add(s.speaker);
            lines.push({ file: f.path, node: n.title, line: s.line, speaker: s.speaker, text: s.text, kind: s.kind });
            if (s.kind !== 'line') visit(s.body, s.text, condition);
            break;
          case 'if':
            for (const c of s.clauses) visit(c.body, option, c.condition ?? '그 밖');
            break;
          case 'once':
            visit(s.body, option, '처음 한 번'); visit(s.elseBody, option, '두 번째부터');
            break;
          case 'jump':
            if (s.target) edges.push({ from: n.title, to: s.target, line: s.line, detour: s.detour, option, condition });
            break;
          default: break;
        }
      }
    };
    visit(n.body);
    nodes.push({
      title: n.title, file: f.path, line: n.line, endLine: n.endLine,
      headers: n.headers.map((h) => ({ key: h.key, value: h.value })),
      lineCount, speakers: [...speakers],
    });
  }
}

// ---------------- 1. 노드 위치 (position: x,y) ----------------

export interface Point { x: number; y: number }

/** "120,-40" → {x:120, y:-40}. 모양이 틀리면 undefined */
export function parsePosition(value: string | undefined): Point | undefined {
  if (!value) return undefined;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/u.exec(value);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : undefined;
}

export function nodePosition(n: { headers: { key: string; value: string }[] }): Point | undefined {
  return parsePosition(n.headers.find((h) => h.key === 'position')?.value);
}

const positionLine = (p: Point) => `position: ${Math.round(p.x)},${Math.round(p.y)}`;

/**
 * 노드마다 position 머리글을 넣거나 고친다. 이미 있으면 그 줄만 바꾸고, 없으면 title 줄 바로 아래에 넣는다.
 * 이 파일에 없는 제목은 건너뛴다.
 */
export function setPositions(text: string, positions: Record<string, Point>): string {
  const file = parseYarn(text, '');
  const { lines, eol } = splitText(text);
  const seen = new Set<string>();
  const targets = file.nodes.filter((n) => {
    if (!(n.title in positions) || seen.has(n.title)) return false;
    seen.add(n.title);
    return true;
  });
  // 아래 노드부터 고쳐야 위 노드의 줄 번호가 밀리지 않는다
  targets.sort((a, b) => b.line - a.line);
  for (const n of targets) {
    const p = positions[n.title]!;
    const h = n.headers.find((x) => x.key === 'position');
    if (h) lines[h.line - 1] = indentOf(lines[h.line - 1]!) + positionLine(p);
    else lines.splice(n.line, 0, indentOf(lines[n.line - 1]!) + positionLine(p));
  }
  return lines.join(eol);
}

/** 두 글이 position 머리글 줄만 다른가 (쓰기 화면의 '위치만 바뀜' 표시용, 가볍게 줄로만 본다) */
export function onlyPositionsChanged(a: string, b: string): boolean {
  if (a === b) return false;
  const strip = (s: string) => s.split(/\r?\n/u).filter((l) => !/^\s*position\s*:\s*-?\d/u.test(l)).join('\n');
  return strip(a) === strip(b);
}

// ---------------- 2. 새 노드 ----------------

/** 입력을 노드 제목 모양으로: 띄어쓰기·기호는 _, 숫자로 시작하면 앞에 _ */
export function suggestTitle(input: string): string {
  const t = input.trim().replace(/\s+/gu, '_').replace(/[^\p{L}\p{N}_]/gu, '_');
  return /^\p{N}/u.test(t) ? `_${t}` : t;
}

/** 파일 끝에 빈 노드를 붙인다. 돌려주는 line 은 새 title 줄 번호(1부터) */
export function appendNode(text: string, title: string, pos?: Point): { text: string; line: number } {
  if (!ID_RE.test(title)) throw new Error(`"${title}" 는 노드 제목으로 쓸 수 없습니다.`);
  const { eol } = splitText(text);
  const block = [`title: ${title}`, ...(pos ? [positionLine(pos)] : []), '---', '', '==='];
  let head = text;
  if (head.trim() === '') head = '';
  else if (head.endsWith('\n')) head += eol;
  else head += eol + eol;
  const line = head === '' ? 1 : head.split(/\r?\n/u).length;
  return { text: head + block.join(eol) + eol, line };
}

// ---------------- 3. 선 잇기 ----------------

/** 노드가 맨 끝에서 조건 없이 다른 노드로 넘어가면 그 jump */
export function endJump(n: YarnNode): JumpStmt | undefined {
  const last = n.body[n.body.length - 1];
  return last?.kind === 'jump' && !last.detour ? last : undefined;
}

export type NewLink = { kind: 'jump'; to: string } | { kind: 'option'; to: string; text: string };

/** 선택지 글에서 Yarn 이 특별하게 읽는 글자를 막는다 */
export function escapeLineText(s: string): string {
  return s.trim()
    .replace(/\\/gu, '\\\\')
    .replace(/([#{}<>[\]])/gu, '\\$1')
    .replace(/\/\//gu, '\\/\\/');
}

/**
 * 노드 몸통 끝(=== 바로 위, 끝의 빈 줄은 건너뛴다)에 jump 나 선택지를 넣는다.
 * replaceEnd 이면 맨 끝의 조건 없는 jump 줄을 지우고 그 자리에 넣는다.
 * 돌려주는 line 은 넣은 첫 줄 번호(1부터).
 */
export function insertLink(text: string, from: string, link: NewLink, opts: { replaceEnd?: boolean } = {}): { text: string; line: number } {
  if (!ID_RE.test(link.to)) throw new Error(`"${link.to}" 는 노드 제목이 아닙니다.`);
  const file = parseYarn(text, '');
  const n = findNode(file, from);
  const { lines, eol } = splitText(text);
  const add = link.kind === 'jump'
    ? [`<<jump ${link.to}>>`]
    : [`-> ${escapeLineText(link.text) || '…'}`, `    <<jump ${link.to}>>`];

  const end = endJump(n);
  if (opts.replaceEnd && end) {
    const ind = indentOf(lines[end.line - 1]!);
    lines.splice(end.line - 1, 1, ...add.map((l) => ind + l));
    return { text: lines.join(eol), line: end.line };
  }
  if (end && !opts.replaceEnd) throw new Error(`이 노드는 이미 ${end.target ?? '다른 노드'} 로 넘어갑니다.`);

  const closeIdx = Math.min(n.endLine, lines.length) - 1; // === 줄 (0부터)
  const startIdx = n.bodyStart - 1;
  let at = closeIdx;
  while (at > startIdx && isBlank(lines[at - 1]!)) at--;
  if (at === startIdx) {
    // 몸통이 비었으면 빈 줄을 새 줄로 바꾼다
    lines.splice(startIdx, closeIdx - startIdx, ...add);
    return { text: lines.join(eol), line: startIdx + 1 };
  }
  lines.splice(at, 0, ...add);
  return { text: lines.join(eol), line: at + 1 };
}

// ---------------- 4. 선 지우기 ----------------

export type JumpPlace =
  | { kind: 'plain'; line: number; text: string }
  | { kind: 'option'; line: number; text: string; optionLine: number; optionEnd: number; optionText: string; onlyJump: boolean }
  | { kind: 'conditional'; line: number; text: string; blockLine: number };

/** 그 줄의 jump 가 어디 들어 있는지: 맨 밖 / 선택지 안 / 조건(<<if>>·<<once>>) 안 */
export function jumpPlace(text: string, nodeTitle: string, line: number): JumpPlace | undefined {
  const file = parseYarn(text, '');
  const n = file.nodes.find((x) => x.title === nodeTitle);
  if (!n) return undefined;
  const { lines } = splitText(text);
  const raw = lines[line - 1]?.trim() ?? '';
  type Frame = { kind: 'option' | 'cond'; stmt: Stmt };
  let found: Frame[] | undefined;
  const visit = (stmts: Stmt[], stack: Frame[]) => {
    for (const s of stmts) {
      if (found) return;
      if (s.kind === 'jump' && s.line === line) { found = stack; return; }
      switch (s.kind) {
        case 'option': case 'lineGroup': visit(s.body, [...stack, { kind: 'option', stmt: s }]); break;
        case 'if': for (const c of s.clauses) visit(c.body, [...stack, { kind: 'cond', stmt: s }]); break;
        case 'once': visit(s.body, [...stack, { kind: 'cond', stmt: s }]); visit(s.elseBody, [...stack, { kind: 'cond', stmt: s }]); break;
        default: break;
      }
    }
  };
  visit(n.body, []);
  if (!found) return undefined;
  const cond = found.find((f) => f.kind === 'cond');
  if (cond || !/^<<\s*(jump|detour)\b/u.test(raw)) {
    return { kind: 'conditional', line, text: raw, blockLine: cond?.stmt.line ?? line };
  }
  const opt = found[found.length - 1];
  if (!opt) return { kind: 'plain', line, text: raw };
  const o = opt.stmt as Extract<Stmt, { kind: 'option' | 'lineGroup' }>;
  const optionEnd = optionEndLine(lines, o.line, n.endLine);
  const inner = lines.slice(o.line, optionEnd).filter((l) => !isBlank(l) && !l.trim().startsWith('//'));
  return { kind: 'option', line, text: raw, optionLine: o.line, optionEnd, optionText: o.text, onlyJump: inner.length === 1 };
}

/** 선택지 줄부터 그보다 깊게 들여 쓴 줄까지의 마지막 줄 번호(1부터) */
function optionEndLine(lines: string[], optionLine: number, nodeEnd: number): number {
  const base = indentWidth(lines[optionLine - 1]!);
  let last = optionLine;
  for (let k = optionLine; k < nodeEnd - 1 && k < lines.length; k++) {
    const l = lines[k]!;
    if (isBlank(l)) continue;
    if (indentWidth(l) > base) { last = k + 1; continue; }
    break;
  }
  return last;
}

/** from~to 줄(1부터, 끝 포함)을 지운다 */
export function removeLines(text: string, from: number, to = from): string {
  const { lines, eol } = splitText(text);
  lines.splice(from - 1, to - from + 1);
  return lines.join(eol);
}

// ---------------- 5. 판 순서 ----------------

export interface OrderStage {
  /** 순서 노드가 넘어가는 판 첫 노드 */
  title: string;
  /** 판이 끝에서 넣는 값(글 그대로, 예: 72) */
  value: string;
  /** 판 안에서 값을 넣고 순서 노드로 돌아오는 노드들 */
  returners: string[];
  /** 판에 든 노드(첫 노드부터 순서 노드 앞까지 갈 수 있는 것) */
  members: string[];
}

export interface OrderInfo {
  node: string;
  file: string;
  variable: string;
  /** <<if>> 줄과 <<endif>> 줄(1부터) */
  ifLine: number;
  endifLine: number;
  /** 처음 값(글 그대로, 예: 0) */
  start: string;
  clauses: { value: string; target: string; line: number }[];
  /** 지금 순서대로 이은 판 */
  sequence: string[];
  /** 마지막 판 다음(판이 아닌 노드, 예: 닫는_장면) */
  end?: string;
  stages: OrderStage[];
  /** 알아본 판 가운데 지금 순서에 없는 것 */
  missing: string[];
}

const COND_RE = new RegExp(`^\\s*(\\$${ID_RE.source.slice(1, -1)})\\s*(?:==|\\bis\\b|\\beq\\b)\\s*(-?\\d+(?:\\.\\d+)?|"(?:[^"\\\\]|\\\\.)*"|true|false)\\s*$`, 'u');

/** 값 글을 견주기 좋게: 72 와 72.0, "a" 와 "a" */
export function normValue(s: string): string {
  const t = s.trim();
  if (/^-?\d+(?:\.\d+)?$/u.test(t)) return `n:${Number(t)}`;
  if (/^".*"$/u.test(t)) return `s:${t.slice(1, -1)}`;
  return `r:${t}`;
}

function nodeJumps(n: YarnNode): string[] {
  const out: string[] = [];
  walk(n.body, (s) => { if (s.kind === 'jump' && s.target) out.push(s.target); });
  return out;
}

/** 순서 모양의 <<if>>: 모든 갈래가 `$X == 값` 이고, 몸통은 jump 하나(주석 빼고) */
function orderIf(n: YarnNode): { stmt: IfStmt; variable: string; clauses: OrderInfo['clauses'] } | undefined {
  for (const s of n.body) {
    if (s.kind !== 'if' || s.clauses.length < 2) continue;
    let variable: string | undefined;
    const clauses: OrderInfo['clauses'] = [];
    let ok = true;
    for (const c of s.clauses) {
      const m = c.condition ? COND_RE.exec(c.condition) : null;
      const only = c.body.length === 1 ? c.body[0] : undefined;
      if (!m || (variable && m[1] !== variable) || only?.kind !== 'jump' || only.detour || !only.target) { ok = false; break; }
      variable = m[1];
      clauses.push({ value: m[2]!, target: only.target, line: c.line });
    }
    if (ok && variable) return { stmt: s, variable, clauses };
  }
  return undefined;
}

/** <<if>> 줄에서 짝 <<endif>> 줄을 찾는다(1부터) */
function findEndif(lines: string[], ifLine: number, nodeEnd: number): number {
  let depth = 0;
  for (let k = ifLine - 1; k < nodeEnd - 1 && k < lines.length; k++) {
    const t = lines[k]!.trim();
    if (/^<<\s*if\b/u.test(t)) depth++;
    else if (/^<<\s*endif\s*>>/u.test(t)) { depth--; if (depth === 0) return k + 1; }
  }
  return -1;
}

/**
 * "순서 노드"를 알아본다. 한 노드가 `<<if $X == a>> <<jump A>> <<elseif $X == b>> <<jump B>> …` 모양이고,
 * 그 대상(판)들이 끝에서 `<<set $X = 값>>` 뒤 이 노드로 돌아오면 순서 노드다.
 */
export function findOrders(files: YarnFile[]): OrderInfo[] {
  const byTitle = new Map<string, { node: YarnNode; file: string }>();
  for (const f of files) for (const n of f.nodes) if (!byTitle.has(n.title)) byTitle.set(n.title, { node: n, file: f.path });
  const out: OrderInfo[] = [];
  const adj = new Map<string, string[]>();
  const preds = new Map<string, Set<string>>();
  for (const [t, { node }] of byTitle) {
    const js = nodeJumps(node);
    adj.set(t, js);
    for (const j of js) { if (!preds.has(j)) preds.set(j, new Set()); preds.get(j)!.add(t); }
  }

  for (const [title, { node, file }] of byTitle) {
    const oi = orderIf(node);
    if (!oi) continue;
    const { variable } = oi;

    // 값을 넣고 이 노드로 돌아오는 노드
    const returnValue = new Map<string, string>();
    for (const [t, { node: m }] of byTitle) {
      if (t === title) continue;
      let value: string | undefined;
      let back = false;
      walk(m.body, (s) => {
        if (s.kind === 'set' && s.variable === variable && (s.op === '=' || s.op === 'to')) value = s.expression;
        if (s.kind === 'jump' && s.target === title) back = true;
      });
      if (back && value !== undefined) returnValue.set(t, value);
    }
    if (returnValue.size === 0) continue;

    // 판에 든 노드: 첫 노드에서 갈 수 있는 노드. 순서 노드와 순서 노드가 직접 넘어가는 다른 대상(다른 판·끝)에는 들어가지 않는다
    // (끝 장면에서 판으로 돌아가는 선택지가 있어도 끝 장면이 판이 되지 않게)
    const direct = new Set(oi.clauses.map((c) => c.target));
    const reach = (from: string) => {
      const seen = new Set<string>([from]);
      const queue = [from];
      const order: string[] = [];
      while (queue.length) {
        const t = queue.shift()!;
        order.push(t);
        for (const j of adj.get(t) ?? []) if (j !== title && !direct.has(j) && !seen.has(j) && byTitle.has(j)) { seen.add(j); queue.push(j); }
      }
      return order;
    };
    const stageFrom = (entry: string): OrderStage | undefined => {
      const members = reach(entry);
      const returners = members.filter((m) => returnValue.has(m));
      if (!returners.length) return undefined;
      return { title: entry, value: returnValue.get(returners[0]!)!, returners, members };
    };

    const stages: OrderStage[] = [];
    const stageOf = new Map<string, OrderStage>();
    for (const c of oi.clauses) {
      if (stageOf.has(c.target)) continue;
      const st = stageFrom(c.target);
      if (st) { stages.push(st); stageOf.set(c.target, st); }
    }
    if (stages.length < 2) continue;

    // 순서에서 빠진 판: 돌아오는 노드인데 어느 판에도 들지 않은 것 → 거슬러 올라가 첫 노드를 찾는다
    const covered = new Set(stages.flatMap((s) => s.members));
    for (const r of returnValue.keys()) {
      if (covered.has(r)) continue;
      const back = new Set<string>([r]);
      const queue = [r];
      while (queue.length) {
        const t = queue.shift()!;
        for (const p of preds.get(t) ?? []) if (p !== title && !back.has(p)) { back.add(p); queue.push(p); }
      }
      const roots = [...back].filter((t) => [...(preds.get(t) ?? [])].every((p) => p === title || p === t));
      const entry = roots.length === 1 ? roots[0]! : r;
      const st = stageFrom(entry);
      if (st && !stageOf.has(entry)) { stages.push(st); stageOf.set(entry, st); for (const m of st.members) covered.add(m); }
    }

    // 지금 순서: 처음 값 → 그 갈래의 판 → 그 판이 넣는 값 → …
    let declared: string | undefined;
    for (const { node: m } of byTitle.values()) walk(m.body, (s) => { if (s.kind === 'declare' && s.variable === variable && declared === undefined) declared = s.expression; });
    const first = oi.clauses.find((c) => declared !== undefined && normValue(c.value) === normValue(declared)) ?? oi.clauses[0]!;
    const sequence: string[] = [];
    let end: string | undefined;
    let cur = normValue(first.value);
    for (let step = 0; step <= oi.clauses.length; step++) {
      const c = oi.clauses.find((x) => normValue(x.value) === cur);
      if (!c) break;
      const st = stageOf.get(c.target);
      if (!st) { end = c.target; break; }
      if (sequence.includes(st.title)) break;
      sequence.push(st.title);
      cur = normValue(st.value);
    }

    const { lines } = splitText(fileText(files, file, node));
    out.push({
      node: title, file, variable,
      ifLine: oi.stmt.line,
      endifLine: findEndif(lines, oi.stmt.line, node.endLine),
      start: first.value,
      clauses: oi.clauses,
      sequence, end, stages,
      missing: stages.map((s) => s.title).filter((t) => !sequence.includes(t)),
    });
  }
  return out;
}

/** findEndif 에 쓸 원문 줄: YarnFile 에는 원문이 없으니 노드 몸통 줄로 다시 만든다 */
function fileText(_files: YarnFile[], _path: string, node: YarnNode): string {
  // bodyLines 는 bodyStart 줄부터다. 그 앞은 빈 줄로 채워 줄 번호를 맞춘다.
  return [...Array(node.bodyStart - 1).fill(''), ...node.bodyLines].join('\n');
}

/**
 * "a 다음은 c" 로 순서를 바꾼다. a 가 null 이면 맨 처음.
 * - c 가 a 뒤에 있으면 사이 판을 건너뛴다(72 → 68).
 * - c 가 순서에 없으면 a 바로 뒤에 넣는다.
 * - c 가 a 앞에 있으면 c 를 a 뒤로 옮긴다.
 * - a 가 순서에 없으면 a 를 c 바로 앞에 넣는다.
 */
export function orderAfter(seq: string[], a: string | null, c: string): string[] {
  if (a === c) return seq;
  let s = [...seq];
  if (a !== null && !s.includes(a)) {
    const ic = s.indexOf(c);
    if (ic < 0) return [...s, a, c];
    s.splice(ic, 0, a);
    return s;
  }
  const ia = a === null ? -1 : s.indexOf(a);
  const ic = s.indexOf(c);
  if (ic < 0) { s.splice(ia + 1, 0, c); return s; }
  if (ic > ia) { s.splice(ia + 1, ic - ia - 1); return s; }
  s = s.filter((x) => x !== c);
  s.splice(s.indexOf(a!) + 1, 0, c);
  return s;
}

/** a 를 마지막 판으로(뒤의 판은 순서에서 뺀다). a 가 순서에 없으면 끝에 붙인다 */
export function orderEndAfter(seq: string[], a: string | null): string[] {
  if (a === null) return [];
  const ia = seq.indexOf(a);
  return ia < 0 ? [...seq, a] : seq.slice(0, ia + 1);
}

/**
 * 순서 노드의 <<if>> 사슬을 새 순서로 다시 쓴다. 그 <<if>>~<<endif>> 안 줄만 바꾸고 그 밖(주석·declare)은 그대로.
 * 갈래 안에 있던 주석은 같은 대상 갈래로 옮겨 남기고, 대상이 빠지면 맨 끝 갈래에 남긴다.
 * 판 끝의 <<set $X = N>> 은 건드리지 않는다(값은 판 번호 그대로, 순서는 이 노드만 정한다).
 */
export function rewriteOrder(text: string, info: Pick<OrderInfo, 'node' | 'variable' | 'start' | 'stages'>, sequence: string[], end?: string): string {
  const file = parseYarn(text, '');
  const n = findNode(file, info.node);
  const oi = orderIf(n);
  if (!oi || oi.variable !== info.variable) throw new Error(`"${info.node}" 노드의 순서 <<if>> 를 찾지 못했습니다. 쓰기 화면에서 확인해 주세요.`);
  const { lines, eol } = splitText(text);
  const ifIdx = oi.stmt.line - 1;
  const endif = findEndif(lines, oi.stmt.line, n.endLine);
  if (endif < 0) throw new Error('순서 <<if>> 가 <<endif>> 로 닫히지 않았습니다.');
  if (!sequence.length && !end) throw new Error('판이 하나도 없으면 순서를 만들 수 없습니다.');
  const value = new Map(info.stages.map((s) => [s.title, s.value]));
  for (const t of sequence) if (!value.has(t)) throw new Error(`"${t}" 는 판으로 알아보지 못한 노드입니다.`);

  const ind = indentOf(lines[ifIdx]!);
  const firstJump = lines.slice(ifIdx + 1, endif - 1).find((l) => /^\s*<<\s*jump\b/u.test(l));
  const inner = firstJump ? indentOf(firstJump) : ind + '    ';

  // 갈래 몸통의 jump 아닌 줄(주석 등)을 대상별로 모아 둔다
  const extra = new Map<string, { before: string[]; after: string[] }>();
  oi.clauses.forEach((c, k) => {
    const from = c.line; // 갈래 머리 다음 줄부터
    const to = (oi.clauses[k + 1]?.line ?? endif) - 1;
    const keep = { before: [] as string[], after: [] as string[] };
    let seenJump = false;
    for (let li = from; li < to; li++) {
      const l = lines[li]!;
      if (/^\s*<<\s*jump\b/u.test(l)) { seenJump = true; continue; }
      if (isBlank(l)) continue;
      (seenJump ? keep.after : keep.before).push(l);
    }
    if (keep.before.length || keep.after.length) {
      const had = extra.get(c.target);
      if (had) { had.before.push(...keep.before); had.after.push(...keep.after); } else extra.set(c.target, keep);
    }
  });

  const chain: { value: string; target: string }[] = [];
  let prev = info.start;
  for (const t of sequence) { chain.push({ value: prev, target: t }); prev = value.get(t)!; }
  if (end) chain.push({ value: prev, target: end });

  const out: string[] = [];
  chain.forEach((c, k) => {
    out.push(`${ind}<<${k === 0 ? 'if' : 'elseif'} ${info.variable} == ${c.value}>>`);
    const e = extra.get(c.target);
    if (e) out.push(...e.before);
    out.push(`${inner}<<jump ${c.target}>>`);
    if (e) out.push(...e.after);
    extra.delete(c.target);
  });
  for (const e of extra.values()) out.push(...e.before, ...e.after); // 빠진 대상의 주석
  out.push(`${ind}<<endif>>`);
  lines.splice(ifIdx, endif - ifIdx, ...out);
  return lines.join(eol);
}

// ---------------- 6. 노드 지우기 ----------------

/**
 * 노드 하나(머리글 첫 줄 ~ ===)를 지운다. 바로 뒤 빈 줄 하나도 함께 지워 노드 사이 간격을 지킨다
 * (뒤가 파일 끝이면 앞 빈 줄 하나). 다른 줄은 건드리지 않는다.
 */
export function removeNode(text: string, node: Pick<YarnNode, 'line' | 'headers' | 'endLine'>): string {
  const { lines } = splitText(text);
  let from = Math.min(node.line, ...node.headers.map((h) => h.line));
  let to = node.endLine;
  if (to < lines.length && lines[to]!.trim() === '') to++;
  else if (from > 1 && lines[from - 2]!.trim() === '') from--;
  return removeLines(text, from, to);
}
