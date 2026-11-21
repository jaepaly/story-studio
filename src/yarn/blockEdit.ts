// 쓰기 화면 블록 편집기가 쓰는 순수 글 변환 함수들.
// .yarn 글을 읽어 '블록' 나무로 만들고, 블록을 고치거나 옮기면 해당 줄만 바꾼 새 글을 돌려준다.
// 원칙: 고친 줄(옮긴 줄) 말고는 한 글자도 바꾸지 않는다(주석·빈 줄·#line: 태그·들여쓰기·줄바꿈 모양·BOM 유지).
// 화면(web)에서도 불러 쓰므로 node 모듈을 쓰지 않는다.

import type { IfStmt, LineGroupStmt, OptionStmt, Stmt, YarnNode } from './ast.js';
import { parseYarn, walk } from './parse.js';
import {
  deleteLines, indentOf, indentUnit, insertLines, lineList, replaceLine, splitLine, splitSpeaker, stmtLastLine,
} from './lineEdit.js';

// ---------------- 블록 모양 ----------------

interface Base {
  /** 화면에서 쓰는 이름(React key). 아직 글에 없는 새 블록이 있을 때도 흔들리지 않는다 */
  key: string;
  /** 첫 줄(1부터) */
  line: number;
  /** 마지막 줄(안쪽 블록, <<endif>> 포함) */
  last: number;
  /** 줄 앞 공백 */
  indent: string;
}

/** 대사(화자 있음)와 해설(화자 없음) */
export interface LineBlock extends Base {
  kind: 'line';
  speaker?: string;
  /** 화면에 보이는 글(막음 글자 \# 등을 푼 것) */
  text: string;
  /** 줄 끝 <<if>> 조건 */
  condition?: string;
  tags: string[];
  /** 아직 글에 없는, 이제 막 쓰기 시작한 블록 */
  pending?: boolean;
}
export interface CommandBlock extends Base { kind: 'command'; name: string; args: string }
export interface SetBlock extends Base { kind: 'set'; variable: string; op: string; expression: string }
export interface DeclareBlock extends Base { kind: 'declare'; variable: string; expression: string; type?: string }
export interface JumpBlock extends Base { kind: 'jump'; detour: boolean; target?: string; expression?: string }
export interface CommentBlock extends Base { kind: 'comment'; text: string }
/** 이 편집기가 블록으로 다루지 않는 줄(원문 그대로 보이고, 고치면 그 줄 글을 고친다) */
export interface RawBlock extends Base { kind: 'raw'; lines: string[]; label: string }

export interface OptionItem {
  key: string; line: number; last: number; indent: string;
  speaker?: string; text: string; condition?: string; tags: string[];
  body: Body;
  pending?: boolean;
}
export interface OptionsBlock extends Base { kind: 'options'; random: boolean; items: OptionItem[]; marker: string }

export interface Clause {
  key: string; line: number;
  keyword: 'if' | 'elseif' | 'else';
  condition?: string;
  body: Body;
}
export interface IfBlock extends Base { kind: 'if'; clauses: Clause[]; /** <<endif>> 줄. 닫히지 않았으면 없음 */ endLine?: number }

export type Block = LineBlock | CommandBlock | SetBlock | DeclareBlock | JumpBlock | CommentBlock | RawBlock | OptionsBlock | IfBlock;

/** 블록이 놓이는 자리 하나(노드 몸통, 선택지 안, 조건 안) */
export interface Body {
  /** 이 몸통을 담은 것의 key(노드면 'n'+제목줄) */
  owner: string;
  blocks: Block[];
  /** 비었을 때 넣는 자리(이 줄 앞) */
  at: number;
  /** 안쪽 블록 들여쓰기 */
  indent: string;
  /** 비었을 때 at 줄이 빈 줄이면 넣지 않고 그 빈 줄을 바꾼다(빈 노드의 --- 다음 빈 줄) */
  replaceBlank?: boolean;
}

export interface NodeBlocks {
  key: string;
  title: string;
  /** title: 줄 */
  line: number;
  headers: { key: string; value: string; line: number }[];
  bodyStart: number;
  endLine: number;
  body: Body;
}

/** 아직 글에 넣지 않은 새 블록(대사·해설·선택지). 첫 글자를 치면 글에 들어간다 */
export interface Pending {
  /** 이 줄 앞에 넣는다(replaceBlank 면 이 빈 줄을 바꾼다) */
  at: number;
  indent: string;
  /** "-> " "=> " (선택지·무작위) */
  marker?: string;
  speaker?: string;
  replaceBlank?: boolean;
}

export interface BlockDoc {
  nodes: NodeBlocks[];
  unit: string;
  /** 글 전체 줄(BOM 뺀 첫 줄) */
  lines: string[];
}

// ---------------- 대사 글 막음(이스케이프) ----------------

/** 대사 안에서 \ 로 막을 수 있는 글자(parse.ts parseLineText 와 같다) */
const ESCAPABLE = '\\<>{}#/[]:';

export interface TextMap {
  /** 화면에 보이는 글 */
  display: string;
  /** display 의 글자 k 가 원문의 어디서 시작하는지. at[display.length] = raw.length */
  at: number[];
  /** {…} 변수 자리(display 기준 [시작, 끝)) */
  exprs: [number, number][];
}

/** 원문 대사 글(막음 글자 포함)을 화면 글로 푼다. {…} 는 그대로 둔다 */
export function unescapeText(raw: string): TextMap {
  let display = '';
  const at: number[] = [];
  const exprs: [number, number][] = [];
  for (let k = 0; k < raw.length; k++) {
    const ch = raw[k]!;
    if (ch === '\\' && k + 1 < raw.length && ESCAPABLE.includes(raw[k + 1]!)) {
      at.push(k); display += raw[k + 1]; k++; continue;
    }
    if (ch === '{') {
      const e = exprEnd(raw, k + 1);
      if (e >= 0) {
        const s = display.length;
        for (let j = k; j <= e; j++) { at.push(j); display += raw[j]; }
        exprs.push([s, display.length]);
        k = e; continue;
      }
    }
    at.push(k); display += ch;
  }
  at.push(raw.length);
  return { display, at, exprs };
}

function exprEnd(s: string, from: number): number {
  let inStr = false;
  for (let k = from; k < s.length; k++) {
    const ch = s[k];
    if (inStr) { if (ch === '\\') { k++; continue; } if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '}') return k;
  }
  return -1;
}

/** 새로 친 글자를 막는다. # [ ] { } \ 는 늘, / 와 < 는 옆 글자와 짝(// <<)이 될 때만 */
function escapeTyped(mid: string, before: string, after: string): string {
  let out = '';
  for (let k = 0; k < mid.length; k++) {
    const ch = mid[k]!;
    const prev = k > 0 ? mid[k - 1] : before;
    const next = k + 1 < mid.length ? mid[k + 1] : after;
    if ('\\#[]{}'.includes(ch)) { out += '\\' + ch; continue; }
    if (ch === '/' && (prev === '/' || next === '/')) { out += '\\/'; continue; }
    if (ch === '<' && (prev === '<' || next === '<')) { out += '\\<'; continue; }
    out += ch;
  }
  return out;
}

/**
 * 원문 대사 글 raw 를 화면 글 next 가 되게 고친다. 바뀐 부분만 막아 넣고, 안 바뀐 앞뒤는 원문 그대로 둔다
 * (그래서 이미 있던 [마크업] 이나 {$변수} 는 그 글자를 건드리지 않는 한 그대로 남는다).
 */
export function editRawText(raw: string, next: string): string {
  const m = unescapeText(raw);
  const old = m.display;
  if (old === next) return raw;
  let p = 0;
  while (p < old.length && p < next.length && old[p] === next[p]) p++;
  let s = 0;
  while (s < old.length - p && s < next.length - p && old[old.length - 1 - s] === next[next.length - 1 - s]) s++;
  let a = p; let b = old.length - s; // old 의 바뀐 범위 [a, b)
  // {…} 변수 자리를 반쯤 건드렸으면 그 자리 전체를 바뀐 범위로 본다(남은 글자는 글자 그대로)
  for (const [es, ee] of m.exprs) {
    const touches = a === b ? (a > es && a < ee) : (a < ee && b > es);
    if (touches) { a = Math.min(a, es); b = Math.max(b, ee); }
  }
  const nb = next.length - (old.length - b);
  const mid = next.slice(a, nb);
  return raw.slice(0, m.at[a]) + escapeTyped(mid, next[a - 1] ?? '', next[nb] ?? '') + raw.slice(m.at[b]);
}

/** 화면 글의 pos 자리에 원문 조각(예: {$이름})을 그대로 넣는다. 돌려주는 것은 새 원문 */
export function insertRawAt(raw: string, pos: number, piece: string): string {
  const m = unescapeText(raw);
  let p = Math.max(0, Math.min(pos, m.display.length));
  // 변수 자리 안이면 그 뒤로
  for (const [es, ee] of m.exprs) if (p > es && p < ee) p = ee;
  return raw.slice(0, m.at[p]) + piece + raw.slice(m.at[p]);
}

// ---------------- 대사 줄 고치기 ----------------

/** 대사·해설·선택지 줄의 화자와 (화면) 글을 바꾼다. 들여쓰기·-> 표시·줄 끝 조건·태그·주석은 그대로 */
export function setLineParts(line: string, speaker: string | undefined, display: string): string {
  const p = splitLine(line);
  const sp = splitSpeaker(p.body);
  const who = speaker?.trim() || undefined;
  const text = display.replace(/\s*[\r\n]+\s*/gu, ' ').trim();
  let rawText = editRawText(sp.text, text);
  if (!who && !p.marker) rawText = guardLineStart(rawText);
  const prefix = who ? (who === sp.speaker ? sp.prefix : `${who}: `) : '';
  const body = (prefix + rawText).trimEnd();
  if (body === p.body) return line;
  let tail = p.tail;
  if (!/\S/u.test(tail)) tail = '';
  else if (!/^\s/u.test(tail) && body) tail = ' ' + tail;
  const marker = p.marker && !/\s$/u.test(p.marker) && body ? p.marker + ' ' : p.marker;
  return p.indent + marker + body + tail;
}

/** 해설이 -> => 로 시작하면 선택지로 읽히므로 > 를 막는다 */
function guardLineStart(raw: string): string {
  return /^[-=]>/u.test(raw) ? raw[0] + '\\' + raw.slice(1) : raw;
}

/** 새 대사·해설·선택지 줄 */
export function makeLine(indent: string, speaker: string | undefined, display: string, marker = ''): string {
  const who = speaker?.trim();
  const text = display.replace(/\s*[\r\n]+\s*/gu, ' ').trim();
  let raw = editRawText('', text);
  if (!who && !marker) raw = guardLineStart(raw);
  return indent + marker + (who ? `${who}: ` : '') + raw;
}

/** 화면 글로 쓸 수 없는 경우의 까닭 */
export function lineTextProblem(display: string, speaker: string | undefined): string | undefined {
  const t = display.trim();
  if (!speaker?.trim() && (t === '===' || t === '---')) return `${t} 만 쓴 줄은 노드 머리·끝으로 읽혀서 쓸 수 없습니다.`;
  return undefined;
}

/** 줄 끝 <<if 조건>> 을 바꾸거나(cond), 넣거나, 뺀다(undefined) */
export function setLineCondition(line: string, cond: string | undefined): string {
  const p = splitLine(line);
  const c = cond?.trim();
  const re = /<<\s*if\s+((?:[^>"]|"(?:[^"\\]|\\.)*"|>(?!>))*)>>/u;
  const m = re.exec(p.tail);
  let tail: string;
  if (m) {
    if (c) tail = p.tail.slice(0, m.index) + `<<if ${c}>>` + p.tail.slice(m.index + m[0].length);
    else {
      const before = p.tail.slice(0, m.index).replace(/[ \t]+$/u, '');
      const after = p.tail.slice(m.index + m[0].length);
      tail = before + (before ? after : after.replace(/^[ \t]+/u, after.trim() ? ' ' : ''));
      if (!tail.trim()) tail = '';
    }
  } else {
    if (!c) return line;
    const rest = p.tail.trim() ? ' ' + p.tail.trimStart() : '';
    tail = ` <<if ${c}>>` + rest;
  }
  if (tail === p.tail) return line;
  return p.indent + p.marker + p.body + tail;
}

// ---------------- 명령 줄(<<…>>) ----------------

/** s 가 << 로 시작할 때 짝 >> 의 끝 위치({…} 와 "…" 안은 건너뜀). 없으면 -1 */
function commandEnd(s: string): number {
  if (!s.startsWith('<<')) return -1;
  let depth = 0; let inStr = false;
  for (let k = 2; k < s.length; k++) {
    const ch = s[k];
    if (inStr) { if (ch === '\\') { k++; continue; } if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '>' && s[k + 1] === '>' && depth === 0) return k + 2;
  }
  return -1;
}

/** 줄의 첫 <<…>> 안쪽을 바꾼다. 들여쓰기와 >> 뒤(태그·주석)는 그대로 */
export function replaceCommandInner(line: string, inner: string): string {
  const indent = indentOf(line);
  const rest = line.slice(indent.length);
  const end = commandEnd(rest);
  if (end < 0) throw new Error('명령 줄이 아닙니다.');
  const next = `${indent}<<${inner}>>${rest.slice(end)}`;
  return next;
}

/** <<…>> 안쪽 글 */
export function commandInner(line: string): string | undefined {
  const rest = line.trimStart();
  const end = commandEnd(rest);
  return end < 0 ? undefined : rest.slice(2, end - 2);
}

const one = (s: string) => s.replace(/\s*[\r\n]+\s*/gu, ' ').trim();

export function setInner(variable: string, op: string, expr: string) { return `set ${one(variable)} ${op} ${one(expr)}`; }
export function declareInner(variable: string, expr: string, type?: string) { return `declare ${one(variable)} = ${one(expr)}${type ? ` as ${type}` : ''}`; }
export function jumpInner(target: string, detour = false) { return `${detour ? 'detour' : 'jump'} ${one(target)}`; }

/** 조건 줄(<<if>> <<elseif>>)의 조건을 바꾼다. keyword 는 그대로 */
export function setClauseCondition(line: string, cond: string): string {
  const inner = commandInner(line);
  if (inner === undefined) throw new Error('조건 줄이 아닙니다.');
  const kw = /^\s*(\S+)/u.exec(inner)?.[1] ?? 'if';
  const next = replaceCommandInner(line, `${kw} ${one(cond)}`);
  return next === line ? line : next;
}

/** set 줄의 변수·셈·값을 바꾼다. 같으면 원래 줄 */
export function setSetParts(line: string, variable: string, op: string, expr: string): string {
  const inner = commandInner(line);
  const cur = inner && /^\s*set\s+(\S+)\s*(=|to|\+=|-=|\*=|\/=|%=)\s*(.*)$/u.exec(inner);
  if (cur && cur[1] === variable && cur[2] === op && cur[3]!.trim() === expr.trim()) return line;
  return replaceCommandInner(line, setInner(variable, op, expr));
}

export function setDeclareParts(line: string, variable: string, expr: string, type?: string): string {
  const inner = commandInner(line);
  const cur = inner && /^\s*declare\s+(\S+)\s*(?:=|to)\s*(.+?)(?:\s+as\s+(\S+))?\s*$/u.exec(inner);
  if (cur && cur[1] === variable && cur[2]!.trim() === expr.trim() && cur[3] === type) return line;
  return replaceCommandInner(line, declareInner(variable, expr, type));
}

export function setJumpTarget(line: string, target: string): string {
  const inner = commandInner(line);
  const cur = inner && /^\s*(jump|detour)\s+(.+?)\s*$/u.exec(inner);
  if (cur && cur[2] === target) return line;
  return replaceCommandInner(line, jumpInner(target, cur?.[1] === 'detour'));
}

// ---------------- 주석 ----------------

/** // 메모 줄의 글을 바꾼다. // 뒤 띄어쓰기 모양은 원래 것을 둔다 */
export function setCommentText(line: string, text: string): string {
  const m = /^([ \t]*\/\/[ \t]?)(.*)$/u.exec(line);
  if (!m) throw new Error('주석 줄이 아닙니다.');
  const t = one(text);
  if (m[2] === t) return line;
  const head = m[1]!.endsWith(' ') || m[1]!.endsWith('\t') || !t ? m[1]! : m[1]! + ' ';
  return (head + t).trimEnd();
}

export function commentLine(indent: string, text: string) { return `${indent}// ${one(text)}`.trimEnd(); }

// ---------------- 조건 칸 채우기 ----------------

export interface SimpleCondition {
  variable: string;
  /** == != > < >= <=, 또는 'true'(참이면) 'false'(거짓이면) */
  op: string;
  /** 원문 값("패", 3, true, $다른) */
  value: string;
}

const COND_OPS: Record<string, string> = {
  '==': '==', 'is': '==', 'eq': '==', '!=': '!=', 'neq': '!=', '>': '>', 'gt': '>', '<': '<', 'lt': '<', '>=': '>=', 'gte': '>=', '<=': '<=', 'lte': '<=',
};
const VAR = String.raw`\$[\p{L}_][\p{L}\p{N}_]*`;
const VALUE = String.raw`"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|${VAR}`;

/** "$a == "x"" 같은 한 덩어리 조건을 칸으로 나눈다. 그보다 복잡하면 undefined(고급: 글로 고치기) */
export function parseSimpleCondition(cond: string | undefined): SimpleCondition | undefined {
  const c = (cond ?? '').trim();
  let m = new RegExp(`^(${VAR})\\s*(==|!=|>=|<=|>|<|is|eq|neq|gte|lte|gt|lt)\\s*(${VALUE})$`, 'u').exec(c);
  if (m) return { variable: m[1]!, op: COND_OPS[m[2]!]!, value: m[3]! };
  m = new RegExp(`^(${VAR})$`, 'u').exec(c);
  if (m) return { variable: m[1]!, op: 'true', value: '' };
  m = new RegExp(`^(?:not\\s+|!\\s*)(${VAR})$`, 'u').exec(c);
  if (m) return { variable: m[1]!, op: 'false', value: '' };
  return undefined;
}

export function formatCondition(c: SimpleCondition): string {
  if (c.op === 'true') return c.variable;
  if (c.op === 'false') return `not ${c.variable}`;
  return `${c.variable} ${c.op} ${c.value}`;
}

/** 원문 값 → 칸에 보일 글("패" → 패) */
export function valueToDisplay(raw: string): string {
  const m = /^"((?:[^"\\]|\\.)*)"$/u.exec(raw.trim());
  return m ? m[1]!.replace(/\\(.)/gu, '$1') : raw.trim();
}

/**
 * 칸에 친 글 → 원문 값. 숫자·true·false·$변수·식은 그대로, 나머지는 "글".
 * asText 면(원래 값이 "글" 이었으면) 늘 "글" 로.
 */
export function valueFromDisplay(display: string, asText = false): string {
  const t = display.trim();
  const quote = (s: string) => `"${s.replace(/["\\]/gu, (c) => '\\' + c)}"`;
  if (asText) return quote(t);
  if (/^"(?:[^"\\]|\\.)*"$/u.test(t)) return t;
  if (/^(?:-?\d+(?:\.\d+)?|true|false)$/u.test(t)) return t;
  if (/[$(]/u.test(t) || /^[-\d\s+*/%.]+$/u.test(t)) return t;
  return quote(t);
}

// ---------------- 블록 나무 만들기 ----------------

const PLACEHOLDER = '새블록자리';

/**
 * 글을 블록 나무로. pending(아직 글에 없는 새 블록)이 있으면 그 자리에 블록 하나를 더 그린다.
 * 돌려주는 줄 번호는 모두 실제 글 기준이고, key 만 새 블록을 넣은 글 기준이라 새 블록이 글에 들어가도 key 가 그대로다.
 */
export function buildBlocks(text: string, pending?: Pending): BlockDoc {
  let virtual = text;
  if (pending) {
    const ph = pending.indent + (pending.marker ?? '') + (pending.speaker ? `${pending.speaker}: ` : '') + PLACEHOLDER;
    virtual = pending.replaceBlank ? replaceLine(text, pending.at, ph) : insertLines(text, pending.at, [ph]);
  }
  const shift = pending && !pending.replaceBlank ? pending.at : undefined;
  /** 새 블록을 넣은 글의 줄 → 실제 글의 줄 */
  const real = (v: number) => (shift !== undefined && v > shift ? v - 1 : v);
  const file = parseYarn(virtual, '');
  const lines = lineList(virtual);
  const unit = indentUnit(text);

  // 한 줄에 문장이 둘 이상인 줄(<<wait 1>> 안녕)
  const count = new Map<number, number>();
  for (const n of file.nodes) walk(n.body, (s) => count.set(s.line, (count.get(s.line) ?? 0) + 1));
  const shared = (l: number) => (count.get(l) ?? 0) > 1;

  const lineData = (l: number) => {
    const p = splitLine(lines[l - 1] ?? '');
    const sp = splitSpeaker(p.body);
    return { speaker: sp.speaker, text: unescapeText(sp.text).display };
  };
  const isPending = (v: number) => !!pending && v === pending.at;

  const rawBlock = (from: number, to: number, label: string): RawBlock => ({
    kind: 'raw', key: `r${from}`, line: real(from), last: real(to), indent: indentOf(lines[from - 1]),
    lines: lines.slice(from - 1, to), label,
  });

  function lastOf(s: Stmt): number {
    if (s.kind === 'enum') {
      for (let n = s.line + 1; n <= lines.length; n++) {
        const t = lines[n - 1]!.trim();
        if (t === '===') break;
        if (/^<<\s*endenum\s*>>/u.test(t)) return n;
      }
    }
    return stmtLastLine(lines, s);
  }

  function body(stmts: Stmt[], from: number, to: number, owner: string, emptyAt: number, emptyIndent: string, replaceBlank = false): Body {
    const out: Block[] = [];
    let covered = from - 1; // 이 줄까지는 블록이 맡았다
    const gaps = (upTo: number) => {
      for (let l = covered + 1; l <= upTo; l++) {
        const raw = lines[l - 1] ?? '';
        const t = raw.trim();
        if (!t) continue;
        if (t.startsWith('//')) {
          out.push({ kind: 'comment', key: `m${l}`, line: real(l), last: real(l), indent: indentOf(raw), text: t.replace(/^\/\/[ \t]?/u, '') });
        } else out.push(rawBlock(l, l, '글'));
      }
      covered = Math.max(covered, upTo);
    };
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i]!;
      if (s.line <= covered) continue; // 한 줄 두 문장의 뒤쪽
      gaps(s.line - 1);
      const indent = indentOf(lines[s.line - 1]);
      const last = lastOf(s);
      if (shared(s.line)) { out.push(rawBlock(s.line, Math.max(s.line, last), '한 줄에 두 문장')); covered = Math.max(s.line, last); continue; }
      switch (s.kind) {
        case 'line': {
          const d = lineData(s.line);
          out.push({
            kind: 'line', key: `b${s.line}`, line: real(s.line), last: real(s.line), indent,
            speaker: d.speaker, text: isPending(s.line) ? '' : d.text, condition: s.condition, tags: s.tags,
            ...(isPending(s.line) ? { pending: true } : {}),
          });
          break;
        }
        case 'option': case 'lineGroup': {
          const group: (OptionStmt | LineGroupStmt)[] = [s];
          while (i + 1 < stmts.length) {
            const nx = stmts[i + 1]!;
            if (nx.kind !== s.kind || nx.newGroup || shared(nx.line)) break;
            group.push(nx); i++;
          }
          const items: OptionItem[] = group.map((o) => {
            const ol = lastOf(o);
            const d = lineData(o.line);
            const oi = indentOf(lines[o.line - 1]);
            return {
              key: `o${o.line}`, line: real(o.line), last: real(ol), indent: oi,
              speaker: d.speaker, text: isPending(o.line) ? '' : d.text, condition: o.condition, tags: o.tags,
              body: body(o.body, o.line + 1, ol, `o${o.line}`, ol + 1, oi + unit),
              ...(isPending(o.line) ? { pending: true } : {}),
            };
          });
          siblingIndent(items.map((x) => x.body));
          const gl = lastOf(group[group.length - 1]!);
          const mk = /^[ \t]*(->|=>)([ \t]*)/u.exec(lines[s.line - 1] ?? '');
          out.push({
            kind: 'options', key: `g${s.line}`, line: real(s.line), last: real(gl), indent, random: s.kind === 'lineGroup', items,
            marker: mk ? `${mk[1]}${mk[2] || ' '}` : s.kind === 'lineGroup' ? '=> ' : '-> ',
          });
          covered = gl;
          continue;
        }
        case 'command':
          out.push({ kind: 'command', key: `b${s.line}`, line: real(s.line), last: real(s.line), indent, name: s.name, args: s.args });
          break;
        case 'set':
          out.push({ kind: 'set', key: `b${s.line}`, line: real(s.line), last: real(s.line), indent, variable: s.variable, op: s.op, expression: s.expression });
          break;
        case 'declare':
          out.push({ kind: 'declare', key: `b${s.line}`, line: real(s.line), last: real(s.line), indent, variable: s.variable, expression: s.expression, type: s.type });
          break;
        case 'jump':
          out.push({ kind: 'jump', key: `b${s.line}`, line: real(s.line), last: real(s.line), indent, detour: s.detour, target: s.target, expression: s.expression });
          break;
        case 'if': {
          out.push(ifBlock(s, last, indent));
          covered = last;
          continue;
        }
        case 'once':
          out.push(rawBlock(s.line, last, '처음 한 번(once)'));
          covered = last;
          continue;
        case 'enum':
          out.push(rawBlock(s.line, last, '열거(enum)'));
          covered = last;
          continue;
        case 'return':
          out.push(rawBlock(s.line, s.line, '돌아가기'));
          break;
        default:
          break;
      }
      covered = Math.max(covered, s.line);
    }
    gaps(to);
    const first = out[0];
    return {
      owner, blocks: out,
      at: out.length ? out[out.length - 1]!.last + 1 : real(emptyAt),
      indent: first ? first.indent : emptyIndent,
      ...(out.length === 0 && replaceBlank ? { replaceBlank: true } : {}),
    };
  }

  function ifBlock(s: IfStmt, last: number, indent: string): IfBlock {
    const closed = /^<<\s*endif\s*>>/u.test((lines[last - 1] ?? '').trim());
    const endLine = closed ? last : undefined;
    const clauses: Clause[] = s.clauses.map((c, k) => {
      const next = s.clauses[k + 1]?.line ?? (endLine ?? last + 1);
      const ci = indentOf(lines[c.line - 1]);
      const kw: Clause['keyword'] = k === 0 ? 'if' : c.condition !== undefined ? 'elseif' : 'else';
      return {
        key: `c${c.line}`, line: real(c.line), keyword: kw, condition: c.condition,
        body: body(c.body, c.line + 1, next - 1, `c${c.line}`, next, ci + unit),
      };
    });
    siblingIndent(clauses.map((c) => c.body));
    return { kind: 'if', key: `i${s.line}`, line: real(s.line), last: real(last), indent, clauses, ...(endLine ? { endLine: real(endLine) } : {}) };
  }

  /** 빈 갈래는 이웃 갈래의 들여쓰기를 따른다(파일 들여쓰기 단위가 섞여 있어도) */
  function siblingIndent(bodies: Body[]) {
    const model = bodies.find((b) => b.blocks.length);
    if (model) for (const b of bodies) if (!b.blocks.length) b.indent = model.indent;
  }

  const nodes: NodeBlocks[] = file.nodes.map((n: YarnNode) => {
    const from = n.bodyStart; const to = n.endLine - 1;
    const allBlank = lines.slice(from - 1, to).every((l) => !l.trim());
    const b = body(n.body, from, to, `n${n.line}`, allBlank && from <= to ? from : n.endLine, '', allBlank && from <= to);
    return {
      key: `n${n.line}`, title: n.title, line: real(n.line), headers: n.headers.map((h) => ({ ...h, line: real(h.line) })),
      bodyStart: real(n.bodyStart), endLine: real(n.endLine), body: b,
    };
  });
  return { nodes, unit, lines: lineList(text) };
}

// ---------------- 넣는 자리(슬롯) ----------------

export interface Slot {
  /** 이 줄 앞에 넣는다 */
  at: number;
  indent: string;
  /** 이 자리가 있는 몸통 */
  owner: string;
  /** 자리 이름(화면 key): owner + 순번 */
  key: string;
  /** 바로 앞 블록(없으면 몸통 처음) */
  after?: string;
  /** 바로 앞 대사의 화자(새 대사의 처음 화자) */
  prevSpeaker?: string;
  replaceBlank?: boolean;
}

/** 몸통 하나의 넣는 자리들: 맨 앞, 블록마다 바로 뒤. 비었으면 하나 */
export function bodySlots(b: Body): Slot[] {
  if (!b.blocks.length) return [{ at: b.at, indent: b.indent, owner: b.owner, key: `${b.owner}:0`, replaceBlank: b.replaceBlank }];
  const out: Slot[] = [{ at: b.blocks[0]!.line, indent: b.blocks[0]!.indent, owner: b.owner, key: `${b.owner}:0` }];
  let speaker: string | undefined;
  b.blocks.forEach((blk, i) => {
    if (blk.kind === 'line') speaker = blk.speaker;
    out.push({ at: blk.last + 1, indent: blk.indent, owner: b.owner, key: `${b.owner}:${i + 1}`, after: blk.key, prevSpeaker: speaker });
  });
  return out;
}

/** 넣기·옮기기 순서 목록의 한 칸 */
export type FlatItem = { t: 'slot'; slot: Slot } | { t: 'open'; key: string } | { t: 'close'; key: string };

/** 노드 하나를 문서 순서로 편다: 자리, 블록 열림, (안쪽), 블록 닫힘 … */
export function flatten(b: Body): FlatItem[] {
  const out: FlatItem[] = [];
  const slots = bodySlots(b);
  out.push({ t: 'slot', slot: slots[0]! });
  b.blocks.forEach((blk, i) => {
    out.push({ t: 'open', key: blk.key });
    for (const inner of innerBodies(blk)) out.push(...flatten(inner));
    out.push({ t: 'close', key: blk.key });
    out.push({ t: 'slot', slot: slots[i + 1]! });
  });
  return out;
}

export function innerBodies(blk: Block): Body[] {
  if (blk.kind === 'options') return blk.items.map((o) => o.body);
  if (blk.kind === 'if') return blk.clauses.map((c) => c.body);
  return [];
}

/** Alt+↑/↓: 블록을 한 자리 위·아래로 옮길 곳. 상자 안팎으로도 한 칸씩 드나든다. 없으면 undefined */
export function moveTarget(nodeBody: Body, key: string, dir: -1 | 1): Slot | undefined {
  const flat = flatten(nodeBody);
  const open = flat.findIndex((f) => f.t === 'open' && f.key === key);
  const close = flat.findIndex((f) => f.t === 'close' && f.key === key);
  if (open < 0 || close < 0) return undefined;
  const before = flat[open - 1]; const after = flat[close + 1];
  const here = [before, after].filter((f): f is Extract<FlatItem, { t: 'slot' }> => f?.t === 'slot').map((f) => f.slot);
  const same = (s: Slot) => here.some((h) => h.at === s.at && h.indent === s.indent);
  if (dir < 0) {
    for (let k = open - 2; k >= 0; k--) { const f = flat[k]!; if (f.t === 'slot' && !same(f.slot)) return f.slot; }
  } else {
    for (let k = close + 2; k < flat.length; k++) { const f = flat[k]!; if (f.t === 'slot' && !same(f.slot)) return f.slot; }
  }
  return undefined;
}

// ---------------- 옮기기·넣기·지우기 ----------------

/**
 * from~to 줄을 at 줄 앞으로 옮기고 들여쓰기를 indent 로 맞춘다(안쪽 줄은 같은 만큼 함께).
 * 빈 줄은 그대로 둔다. 돌려주는 line 은 옮긴 뒤 첫 줄.
 */
export function moveLines(text: string, from: number, to: number, at: number, indent: string): { text: string; line: number } {
  const all = lineList(text);
  if (from < 1 || to < from || to > all.length) throw new RangeError(`${from}~${to}번 줄이 없습니다.`);
  if (at > from && at <= to) throw new Error('블록을 자기 안으로 옮길 수 없습니다.');
  const chunk = all.slice(from - 1, to);
  const base = indentOf(chunk[0]);
  const moved = chunk.map((l) => (!l.trim() ? l : l.startsWith(base) ? indent + l.slice(base.length) : indent + l.trimStart()));
  if (at === from || at === to + 1) {
    // 자리는 그대로, 들여쓰기만
    let t = text;
    moved.forEach((l, k) => { if (l !== chunk[k]) t = replaceLine(t, from + k, l); });
    return { text: t, line: from };
  }
  let t = deleteLines(text, from, to);
  const at2 = at > to ? at - (to - from + 1) : at;
  t = insertLines(t, at2, moved);
  return { text: t, line: at2 };
}

/** 자리에 줄들을 넣는다. 빈 노드의 빈 줄 자리면 그 빈 줄을 첫 줄로 바꾼다 */
export function insertAtSlot(text: string, slot: { at: number; replaceBlank?: boolean }, newLines: string[]): string {
  if (slot.replaceBlank && !(lineList(text)[slot.at - 1] ?? 'x').trim()) {
    const [first, ...rest] = newLines;
    let t = replaceLine(text, slot.at, first ?? '');
    if (rest.length) t = insertLines(t, slot.at + 1, rest);
    return t;
  }
  return insertLines(text, slot.at, newLines);
}

/** 조건 상자에 '아니면 만약' 줄을 넣을 자리(<<else>> 앞, 없으면 <<endif>> 앞) */
export function elseifAt(b: IfBlock): number | undefined {
  const els = b.clauses.find((c) => c.keyword === 'else');
  return els ? els.line : b.endLine;
}

/** 조건 갈래 하나(<<elseif>>/<<else>> 줄과 그 안)를 지울 범위 */
export function clauseRange(b: IfBlock, k: number): [number, number] | undefined {
  const c = b.clauses[k];
  if (!c || k === 0) return undefined;
  const next = b.clauses[k + 1]?.line ?? b.endLine;
  if (next === undefined) return undefined;
  return [c.line, next - 1];
}

// ---------------- 찾기 ----------------

export type Found =
  | { kind: 'block'; block: Block; body: Body; node: NodeBlocks }
  | { kind: 'option'; item: OptionItem; block: OptionsBlock; body: Body; node: NodeBlocks };

/** key 로 블록·선택지 찾기 */
export function findByKey(doc: BlockDoc, key: string): Found | undefined {
  for (const node of doc.nodes) {
    const r = findIn(node.body, key, node);
    if (r) return r;
  }
  return undefined;
}

function findIn(b: Body, key: string, node: NodeBlocks): Found | undefined {
  for (const blk of b.blocks) {
    if (blk.key === key) return { kind: 'block', block: blk, body: b, node };
    if (blk.kind === 'options') {
      for (const it of blk.items) {
        if (it.key === key) return { kind: 'option', item: it, block: blk, body: b, node };
        const r = findIn(it.body, key, node);
        if (r) return r;
      }
    }
    if (blk.kind === 'if') for (const c of blk.clauses) { const r = findIn(c.body, key, node); if (r) return r; }
  }
  return undefined;
}

/** 이 줄을 가진 가장 안쪽 블록(또는 선택지) key. 노드 머리글이면 노드 key */
export function keyAtLine(doc: BlockDoc, line: number): string | undefined {
  for (const node of doc.nodes) {
    if (line >= node.line && line < node.bodyStart) return node.key;
    if (line < node.bodyStart || line > node.endLine) continue;
    return atIn(node.body, line) ?? node.key;
  }
  return undefined;
}

function atIn(b: Body, line: number): string | undefined {
  for (const blk of b.blocks) {
    if (line < blk.line || line > blk.last) continue;
    if (blk.kind === 'options') {
      for (const it of blk.items) {
        if (line < it.line || line > it.last) continue;
        return line === it.line ? it.key : atIn(it.body, line) ?? it.key;
      }
      return blk.key;
    }
    if (blk.kind === 'if') {
      for (const c of blk.clauses) { const r = atIn(c.body, line); if (r) return r; }
      return blk.key;
    }
    return blk.key;
  }
  return undefined;
}

/** 블록·선택지의 줄 범위(오른쪽 원고 강조용) */
export function rangeOf(f: Found): [number, number] {
  return f.kind === 'option' ? [f.item.line, f.item.last] : [f.block.line, f.block.last];
}

/** 문서 순서로 블록과 선택지 key(↑↓ 로 오가기) */
export function orderKeys(doc: BlockDoc, folded?: Set<string>): string[] {
  const out: string[] = [];
  const visit = (b: Body) => {
    for (const blk of b.blocks) {
      if (blk.kind === 'options') { for (const it of blk.items) { out.push(it.key); visit(it.body); } continue; }
      if (blk.kind === 'if') { out.push(blk.key); for (const c of blk.clauses) visit(c.body); continue; }
      out.push(blk.key);
    }
  };
  for (const n of doc.nodes) if (!folded?.has(n.title)) visit(n.body);
  return out;
}
