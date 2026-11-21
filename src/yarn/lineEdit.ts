// 읽기 화면에서 줄을 고치고 넣고 지울 때 쓰는 순수 글 변환 함수들.
// 원칙: 고친 줄 말고는 한 글자도 바꾸지 않는다(주석·빈 줄·줄바꿈 모양·BOM 유지).
// 화면(web)에서도 불러 쓰므로 node 모듈을 쓰지 않는다.

import type { Stmt } from './ast.js';
import { BLOCK_KEYWORDS } from './parse.js';

// ---------------- 줄 단위 다루기 ----------------

interface Span { start: number; end: number; nl: string }

/** 줄마다 [시작, 끝) 과 그 줄의 줄바꿈 글자. BOM 은 첫 줄 앞에서 뺀다(parseYarn 과 같은 줄 번호) */
function spans(text: string): Span[] {
  const out: Span[] = [];
  let k = text.startsWith('﻿') ? 1 : 0;
  let start = k;
  while (k < text.length) {
    const c = text[k];
    if (c === '\r' || c === '\n') {
      const nl = c === '\r' && text[k + 1] === '\n' ? '\r\n' : c;
      out.push({ start, end: k, nl });
      k += nl.length;
      start = k;
      continue;
    }
    k++;
  }
  out.push({ start, end: text.length, nl: '' });
  return out;
}

/** 이 글에서 새 줄에 쓸 줄바꿈(처음 나온 것, 없으면 \n) */
export function eolOf(text: string): string {
  const m = /\r\n|\n|\r/u.exec(text);
  return m ? m[0] : '\n';
}

/** 줄 목록(BOM 뺀 첫 줄, 줄바꿈 뺌). 1번 줄은 [0] */
export function lineList(text: string): string[] {
  return spans(text).map((s) => text.slice(s.start, s.end));
}

/** n번 줄(1부터) 글. 없으면 undefined */
export function getLine(text: string, n: number): string | undefined {
  const s = spans(text)[n - 1];
  return s ? text.slice(s.start, s.end) : undefined;
}

/** n번 줄을 바꾼다. 그 줄의 줄바꿈은 그대로 둔다 */
export function replaceLine(text: string, n: number, line: string): string {
  const s = spans(text)[n - 1];
  if (!s) throw new RangeError(`${n}번 줄이 없습니다.`);
  if (/[\r\n]/u.test(line)) throw new Error('한 줄만 넣을 수 있습니다.');
  return text.slice(0, s.start) + line + text.slice(s.end);
}

/** n번 줄 앞에 줄들을 넣는다. n 이 마지막 줄+1 이면 끝에 붙인다 */
export function insertLines(text: string, n: number, lines: string[]): string {
  if (!lines.length) return text;
  if (lines.some((l) => /[\r\n]/u.test(l))) throw new Error('줄 안에 줄바꿈이 있습니다.');
  const sp = spans(text);
  const eol = eolOf(text);
  if (n >= 1 && n <= sp.length) {
    const at = sp[n - 1]!.start;
    return text.slice(0, at) + lines.join(eol) + eol + text.slice(at);
  }
  if (n === sp.length + 1) {
    // 마지막 줄 뒤: 마지막 줄은 줄바꿈이 없으므로(빈 마지막 줄이면 그 앞에) 붙인다
    const last = sp[sp.length - 1]!;
    if (last.start === last.end && sp.length > 1) return text.slice(0, last.start) + lines.join(eol) + eol;
    return text + eol + lines.join(eol);
  }
  throw new RangeError(`${n}번 줄 앞에 넣을 수 없습니다.`);
}

/** from~to 번 줄(포함)을 지운다 */
export function deleteLines(text: string, from: number, to = from): string {
  const sp = spans(text);
  if (from < 1 || to < from || to > sp.length) throw new RangeError(`${from}~${to}번 줄이 없습니다.`);
  const a = sp[from - 1]!; const b = sp[to - 1]!;
  if (b.nl) return text.slice(0, a.start) + text.slice(b.end + b.nl.length);
  // 마지막 줄까지 지우면 앞 줄의 줄바꿈을 대신 지운다
  if (from > 1) { const p = sp[from - 2]!; return text.slice(0, p.end) + text.slice(b.end); }
  return text.slice(0, a.start) + text.slice(b.end);
}

// ---------------- 한 줄의 모양 ----------------

export interface LineParts {
  /** 줄 앞 공백 */
  indent: string;
  /** "-> " "=> " 같은 선택지·무작위 줄 표시(뒤 공백 포함) */
  marker: string;
  /** 화자·대사 원문(막음 글자 \# 등 그대로) */
  body: string;
  /** body 뒤 나머지 전부(공백, 줄 끝 <<if>> 조건, #태그, // 주석). 원문 그대로 */
  tail: string;
}

/** 대사 줄을 나눈다. indent + marker + body + tail === line */
export function splitLine(line: string): LineParts {
  const indent = /^[ \t]*/u.exec(line)![0];
  let rest = line.slice(indent.length);
  const mk = /^(->|=>)[ \t]*/u.exec(rest);
  const marker = mk ? mk[0] : '';
  rest = rest.slice(marker.length);
  const whole = () => {
    const body = rest.trimEnd();
    return { indent, marker, body, tail: rest.slice(body.length) };
  };
  const t = tailStart(rest);
  if (t < 0) return whole();
  // 꼬리가 조건·태그·주석으로만 되어 있을 때만 꼬리로 본다(대사 안 # 등은 본문)
  let s = rest.slice(t);
  while (s.length) {
    s = s.trimStart();
    if (!s || s.startsWith('//')) break;
    if (s.startsWith('<<')) {
      const end = s.indexOf('>>');
      if (end < 0) return whole();
      s = s.slice(end + 2); continue;
    }
    const m = /^#[^\s#$<]+/u.exec(s);
    if (m) { s = s.slice(m[0].length); continue; }
    return whole();
  }
  const body = rest.slice(0, t).trimEnd();
  return { indent, marker, body, tail: rest.slice(body.length) };
}

/** 막지 않은 #, <<, // 가 처음 나오는 곳({…} 안은 건너뜀). 없으면 -1 */
function tailStart(s: string): number {
  for (let k = 0; k < s.length; k++) {
    const ch = s[k]!;
    if (ch === '\\') { k++; continue; }
    if (ch === '{') { const e = exprEnd(s, k + 1); if (e < 0) return -1; k = e; continue; }
    if (ch === '#' || (ch === '<' && s[k + 1] === '<') || (ch === '/' && s[k + 1] === '/')) return k;
  }
  return -1;
}

/** s[from] 부터 { 의 짝 } 위치("…" 안은 건너뜀). 없으면 -1 */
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

export interface SpeakerParts {
  /** 화자 이름(앞뒤 공백 뺌). 없으면 undefined = 해설 */
  speaker?: string;
  /** 대사 앞 "이름: " 원문(화자가 그대로면 이걸 다시 쓴다) */
  prefix: string;
  /** 대사 글 원문 */
  text: string;
}

/** 본문을 "화자: 대사" 로 나눈다(parseLineText 와 같은 규칙: 막지 않은 첫 : 앞, [ 가 없을 때) */
export function splitSpeaker(body: string): SpeakerParts {
  const k = firstColon(body);
  if (k > 0) {
    const name = body.slice(0, k).trim();
    if (name && !name.includes('[')) {
      const sep = /^:[ \t]*/u.exec(body.slice(k))![0];
      return { speaker: name, prefix: body.slice(0, k + sep.length), text: body.slice(k + sep.length) };
    }
  }
  return { prefix: '', text: body };
}

/** 막지 않은 첫 : 위치({…} 안은 건너뜀). 없으면 -1 */
function firstColon(s: string): number {
  for (let k = 0; k < s.length; k++) {
    const ch = s[k]!;
    if (ch === '\\') { k++; continue; }
    if (ch === '{') { const e = exprEnd(s, k + 1); if (e < 0) return -1; k = e; continue; }
    if (ch === ':') return k;
  }
  return -1;
}

/** 대사 칸에 친 글을 한 줄로(줄바꿈은 띄어쓰기로) */
export function oneLine(text: string): string {
  return text.replace(/[ \t]*(?:\r\n|\r|\n)[ \t]*/gu, ' ').trim();
}

/**
 * 대사(또는 선택지 글) 줄의 화자·글을 바꾼다. 들여쓰기·-> 표시·줄 끝 조건·태그·주석은 원래 것을 둔다.
 * speaker 가 undefined 면 해설(화자 없음).
 */
export function setDialogue(line: string, speaker: string | undefined, text: string): string {
  const p = splitLine(line);
  const sp = splitSpeaker(p.body);
  const t = oneLine(text);
  const who = speaker?.trim() || undefined;
  const prefix = who ? (who === sp.speaker ? sp.prefix : `${who}: `) : '';
  const body = (prefix + t).trimEnd();
  if (body === p.body) return line;
  let tail = p.tail;
  if (tail && !/^\s/u.test(tail) && body) tail = ' ' + tail;
  const marker = p.marker && !/\s$/u.test(p.marker) && body ? p.marker + ' ' : p.marker;
  return p.indent + marker + body + tail;
}

/** 새 대사 줄 */
export function makeDialogue(indent: string, speaker: string | undefined, text: string, marker = ''): string {
  const who = speaker?.trim();
  return indent + marker + (who ? `${who}: ` : '') + oneLine(text);
}

// ---------------- 명령 줄 ----------------

export interface CommandParts { indent: string; name: string; args: string; tail: string }

/**
 * 줄 전체가 명령 하나(<<이름 인자>> 뒤 #태그·// 주석만)일 때 나눈다.
 * if·set·jump 같은 블록 명령이나, 명령 뒤에 대사가 이어지는 줄이면 undefined.
 */
export function splitCommandLine(line: string): CommandParts | undefined {
  const indent = /^[ \t]*/u.exec(line)![0];
  const rest = line.slice(indent.length);
  if (!rest.startsWith('<<')) return undefined;
  let depth = 0; let end = -1;
  for (let k = 2; k < rest.length; k++) {
    const ch = rest[k];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '>' && rest[k + 1] === '>' && depth === 0) { end = k; break; }
  }
  if (end < 0) return undefined;
  const inner = rest.slice(2, end).trim();
  const name = /^\S+/u.exec(inner)?.[0] ?? '';
  if (!name || BLOCK_KEYWORDS.has(name)) return undefined;
  const tail = rest.slice(end + 2);
  if (!/^\s*(?:#[^\s#$<]+\s*)*(?:\/\/.*)?$/u.test(tail)) return undefined;
  return { indent, name, args: inner.slice(name.length).trim(), tail };
}

/** 명령 이름으로 쓸 수 있는지. 안 되면 까닭 */
export function commandNameProblem(name: string): string | undefined {
  const n = name.trim();
  if (!n) return '명령 이름을 고르세요.';
  if (/[\s<>{}#"]/u.test(n)) return '명령 이름에는 띄어쓰기나 < > { } # " 를 쓸 수 없습니다.';
  if (BLOCK_KEYWORDS.has(n)) return `<<${n}>> 은 여기서 고칠 수 없는 문법 명령입니다. 쓰기 화면에서 고치세요.`;
  return undefined;
}

/** 명령 인자 문제 */
export function commandArgsProblem(args: string): string | undefined {
  if (/>>/u.test(args)) return '인자 안에 >> 를 쓸 수 없습니다.';
  if (/[\r\n]/u.test(args)) return '인자는 한 줄이어야 합니다.';
  return undefined;
}

/** 명령 줄의 이름·인자를 바꾼다. 들여쓰기와 뒤 태그·주석은 둔다 */
export function setCommand(line: string, name: string, args: string): string {
  const c = splitCommandLine(line);
  if (!c) throw new Error('명령 줄이 아닙니다.');
  const a = oneLine(args);
  if (c.name === name.trim() && c.args === a) return line;
  return makeCommand(c.indent, name, a) + c.tail;
}

export function makeCommand(indent: string, name: string, args: string): string {
  const a = oneLine(args);
  return `${indent}<<${name.trim()}${a ? ' ' + a : ''}>>`;
}

// ---------------- 대사 안 함정(# [ ] // << { }) ----------------

export type TrapKind = 'hash' | 'markup' | 'comment' | 'command' | 'brace';

export interface Trap { kind: TrapKind; message: string }

const TRAP_MESSAGE: Record<TrapKind, string> = {
  hash: '# 뒤는 태그로 읽혀서 게임에 보이지 않습니다.',
  markup: '[ ] 는 글자 꾸밈(마크업)으로 읽힙니다.',
  comment: '// 뒤는 메모(주석)로 읽혀서 게임에 보이지 않습니다.',
  command: '<< 는 명령의 시작으로 읽힙니다.',
  brace: '짝이 없는 { 나 } 는 변수 자리로 읽혀 오류가 납니다.',
};

/** 대사 글을 돌며 함정 글자를 찾거나 막는다. fix 면 막은 글을 돌려준다 */
function scanTraps(text: string, fix: boolean): { kinds: Set<TrapKind>; out: string } {
  const kinds = new Set<TrapKind>();
  let out = '';
  for (let k = 0; k < text.length; k++) {
    const ch = text[k]!;
    if (ch === '\\') { out += text.slice(k, k + 2); k++; continue; }
    if (ch === '{') {
      const e = exprEnd(text, k + 1);
      if (e >= 0) { out += text.slice(k, e + 1); k = e; continue; }
      kinds.add('brace'); out += fix ? '\\{' : ch; continue;
    }
    if (ch === '}') { kinds.add('brace'); out += fix ? '\\}' : ch; continue; }
    if (ch === '#') { kinds.add('hash'); out += fix ? '\\#' : ch; continue; }
    if (ch === '[' || ch === ']') { kinds.add('markup'); out += fix ? '\\' + ch : ch; continue; }
    if (ch === '/' && text[k + 1] === '/') { kinds.add('comment'); out += fix ? '\\/\\/' : '//'; k++; continue; }
    if (ch === '<' && text[k + 1] === '<') { kinds.add('command'); out += fix ? '\\<\\<' : '<<'; k++; continue; }
    out += ch;
  }
  return { kinds, out };
}

/** 대사 글에 든 함정. 순서는 늘 같다 */
export function lineTraps(text: string): Trap[] {
  const { kinds } = scanTraps(text, false);
  return (Object.keys(TRAP_MESSAGE) as TrapKind[]).filter((k) => kinds.has(k)).map((kind) => ({ kind, message: TRAP_MESSAGE[kind] }));
}

/** 함정 글자를 모두 막아 글자 그대로 보이게(\# \[ \] \/\/ \<\< \{ \}). {…} 변수 자리는 그대로 */
export function escapeTraps(text: string): string {
  return scanTraps(text, true).out;
}

/** 화자 없이 쓴 글에 : 가 있어 앞부분이 화자로 읽히는지 */
export function narrationLooksLikeSpeaker(text: string): boolean {
  return splitSpeaker(text).speaker !== undefined;
}

/** 화자 이름 문제 */
export function speakerProblem(name: string): string | undefined {
  const n = name.trim();
  if (!n) return undefined;
  if (/[:#[\]{}<>\\]|\/\//u.test(n)) return '화자 이름에는 : # [ ] { } < > \\ // 를 쓸 수 없습니다.';
  if (/^(->|=>)/u.test(n)) return '화자 이름은 -> 로 시작할 수 없습니다.';
  return undefined;
}

// ---------------- 들여쓰기와 문장 범위 ----------------

/** 줄 앞 공백 */
export function indentOf(line: string | undefined): string {
  return /^[ \t]*/u.exec(line ?? '')![0];
}

/** 이 파일이 한 단계 들여 쓸 때 쓰는 글자(탭이면 탭, 아니면 가장 작은 공백 수, 없으면 공백 4) */
export function indentUnit(text: string): string {
  let min = Infinity;
  for (const l of lineList(text)) {
    if (!l.trim()) continue;
    if (l.startsWith('\t')) return '\t';
    const n = /^ */u.exec(l)![0].length;
    if (n > 0 && n < min) min = n;
  }
  return Number.isFinite(min) && min >= 2 ? ' '.repeat(min) : '    ';
}

/** 문장의 마지막 줄 번호(선택지 본문, <<endif>>·<<endonce>> 까지). lines 는 lineList 결과 */
export function stmtLastLine(lines: string[], s: Stmt): number {
  switch (s.kind) {
    case 'option': case 'lineGroup':
      return Math.max(s.line, ...s.body.map((b) => stmtLastLine(lines, b)));
    case 'if': case 'once': {
      const open = s.kind === 'if' ? /^<<\s*if[\s>]/u : /^<<\s*once\b/u;
      const close = s.kind === 'if' ? /^<<\s*endif\s*>>/u : /^<<\s*endonce\s*>>/u;
      let depth = 0;
      for (let n = s.line + 1; n <= lines.length; n++) {
        const t = lines[n - 1]!.trim();
        if (t === '===') break;
        if (open.test(t)) depth++;
        else if (close.test(t)) { if (depth === 0) return n; depth--; }
      }
      // 닫히지 않았으면 안쪽 마지막 줄까지
      const inner = s.kind === 'if' ? s.clauses.flatMap((c) => [c.line, ...c.body.map((b) => stmtLastLine(lines, b))]) : [...s.body, ...s.elseBody].map((b) => stmtLastLine(lines, b));
      return Math.max(s.line, ...inner);
    }
    default:
      return s.line;
  }
}

// ---------------- 넣기 틀 ----------------

export type InsertKind = 'line' | 'narration' | 'command' | 'options' | 'if';

/** 선택지 묶음 틀(-> 두 개) */
export function optionsTemplate(indent: string, first = '첫 번째 선택지', second = '두 번째 선택지'): string[] {
  return [`${indent}-> ${first}`, `${indent}-> ${second}`];
}

/** 조건 틀(<<if>> … <<endif>>). 안쪽 줄은 비워 둔다 */
export function ifTemplate(indent: string, condition: string): string[] {
  return [`${indent}<<if ${oneLine(condition)}>>`, `${indent}<<endif>>`];
}

/** 조건 글 문제 */
export function conditionProblem(cond: string): string | undefined {
  const c = cond.trim();
  if (!c) return '조건을 적으세요. 예: $만남_횟수 > 2';
  if (/>>/u.test(c)) return '조건 안에 >> 를 쓸 수 없습니다.';
  return undefined;
}

// ---------------- 바뀐 줄 ----------------

/** saved 에서 current 로 오며 새로 생기거나 바뀐 줄 번호(current 기준). 줄 단위 LCS */
export function changedLines(saved: string, current: string): Set<number> {
  const out = new Set<number>();
  if (saved === current) return out;
  const a = lineList(saved); const b = lineList(current);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf); const B = b.slice(pre, b.length - suf);
  if (A.length * B.length > 4_000_000) { for (let j = 0; j < B.length; j++) out.add(pre + j + 1); return out; }
  const n = A.length; const m = B.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  let i = 0; let j = 0;
  while (j < m) {
    if (i < n && A[i] === B[j]) { i++; j++; }
    else if (i < n && dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else { out.add(pre + j + 1); j++; }
  }
  return out;
}
