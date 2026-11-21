// Yarn Spinner 스크립트 읽기.
// 공식 컴파일러(C#)를 대신하는 것이 아니라, 집필 중 점검과 화면 표시에 쓸 만큼을 읽는다.
// 문법 근거: YarnSpinnerTool/YarnSpinner 의 YarnSpinnerLexer.g4 / YarnSpinnerParser.g4.

import type {
  Diagnostic, LineText, Stmt, YarnFile, YarnNode, IfClause, Severity,
} from './ast.js';

/** 식별자 첫 글자 범위. YarnSpinnerLexer.g4 의 IDENTIFIER_HEAD 를 그대로 옮겼다(한글 음절 포함). */
const HEAD = 'a-zA-Z_\\u00A8\\u00AA\\u00AD\\u00AF\\u00B2-\\u00B5\\u00B7-\\u00BA\\u00BC-\\u00BE\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u00FF'
  + '\\u0100-\\u02FF\\u0370-\\u167F\\u1681-\\u180D\\u180F-\\u1DBF\\u1E00-\\u1FFF\\u200B-\\u200D\\u202A-\\u202E\\u203F-\\u2040\\u2054\\u2060-\\u206F'
  + '\\u2070-\\u20CF\\u2100-\\u218F\\u2460-\\u24FF\\u2776-\\u2793\\u2C00-\\u2DFF\\u2E80-\\u2FFF\\u3004-\\u3007\\u3021-\\u302F\\u3031-\\u303F\\u3040-\\uD7FF'
  + '\\uF900-\\uFD3D\\uFD40-\\uFDCF\\uFDF0-\\uFE1F\\uFE30-\\uFE44\\uFE47-\\uFFFD\\u{10000}-\\u{EFFFD}';
/** 둘째 글자부터는 숫자와 결합 부호도 된다(IDENTIFIER_CHARACTER) */
const REST = HEAD + '0-9\\u0300-\\u036F\\u1DC0-\\u1DFF\\u20D0-\\u20FF\\uFE20-\\uFE2F';
const ID_PART = `[${HEAD}][${REST}]*`;
/** Yarn 식별자(노드 제목, 변수 이름의 $ 뒤) */
export const ID_RE = new RegExp(`^${ID_PART}$`, 'u');
export const VAR_IN_EXPR_RE = new RegExp(`\\$${ID_PART}`, 'gu');

const BLOCK_KEYWORDS = new Set([
  'if', 'elseif', 'else', 'endif', 'set', 'declare', 'jump', 'detour', 'return',
  'once', 'endonce', 'enum', 'case', 'endenum', 'local',
]);

interface Item { lineNo: number; indent: number; content: string }

export class Ctx {
  diagnostics: Diagnostic[] = [];
  constructor(public file: string, public node?: string) {}
  add(severity: Severity, code: string, line: number, message: string) {
    this.diagnostics.push({ severity, code, message, file: this.file, line, node: this.node });
  }
}

export function parseYarn(source: string, path: string): YarnFile {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const ctx = new Ctx(path);
  const fileTags: string[] = [];
  const nodes: YarnNode[] = [];

  let headers: { key: string; value: string; line: number }[] = [];
  let title: string | undefined;
  let titleLine = 0;
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i]!;
    const lineNo = i + 1;
    const t = stripHeaderComment(raw).trim();
    i++;
    if (t === '') continue;

    if (t === '---') {
      // 본문 시작
      const firstHeaderLine = headers[0]?.line ?? lineNo;
      if (!title) ctx.add('error', 'syntax', lineNo, '노드에 title: 머리글이 없습니다.');
      const bodyStart = lineNo + 1;
      const bodyLines: string[] = [];
      let endLine = -1;
      while (i < lines.length) {
        const b = lines[i]!;
        if (b.trim() === '===') { endLine = i + 1; i++; break; }
        bodyLines.push(b);
        i++;
      }
      if (endLine < 0) {
        ctx.add('error', 'syntax', lineNo, `노드 "${title ?? '?'}"가 === 로 닫히지 않았습니다.`);
        endLine = lines.length;
      }
      const name = title ?? `(제목 없음 ${lineNo}행)`;
      const nodeCtx = new Ctx(path, name);
      const items: Item[] = splitAfterCommands(bodyLines.map((text, k) => toItem(text, bodyStart + k)));
      const { stmts } = parseBlock(items, 0, items.length, new Set(), nodeCtx);
      ctx.diagnostics.push(...nodeCtx.diagnostics);
      nodes.push({
        title: name, headers, line: title ? titleLine : firstHeaderLine,
        bodyStart, endLine, bodyLines, body: stmts,
      });
      headers = []; title = undefined; titleLine = 0;
      continue;
    }

    if (t.startsWith('#') && nodes.length === 0 && headers.length === 0 && !title) {
      for (const tag of t.split(/\s+/)) if (tag.startsWith('#') && tag.length > 1) fileTags.push(tag.slice(1));
      continue;
    }

    const m = /^([^:]+?)\s*:\s*(.*)$/u.exec(t);
    if (!m) {
      ctx.add('error', 'syntax', lineNo, `노드 머리글이 아닌 줄이 노드 밖에 있습니다: "${t}"`);
      continue;
    }
    const key = m[1]!.trim();
    const value = m[2]!.trim();
    if (!ID_RE.test(key)) ctx.add('error', 'syntax', lineNo, `머리글 이름 "${key}"은 쓸 수 없는 글자를 포함합니다.`);
    if (key === 'title') {
      if (title) ctx.add('error', 'syntax', lineNo, 'title: 이 두 번 있습니다.');
      if (!ID_RE.test(value)) {
        ctx.add('error', 'syntax', lineNo, `노드 제목 "${value}"은 쓸 수 없습니다. 띄어쓰기·기호 없이 글자·숫자·_ 로만 씁니다.`);
      }
      title = value; titleLine = lineNo;
    } else {
      headers.push({ key, value, line: lineNo });
    }
  }
  if (title || headers.length) {
    ctx.add('error', 'syntax', titleLine || headers[0]!.line, '머리글 뒤에 --- 가 없습니다.');
  }
  return { path, fileTags, nodes, diagnostics: ctx.diagnostics };
}

function stripHeaderComment(s: string): string {
  const k = s.indexOf('//');
  return k >= 0 ? s.slice(0, k) : s;
}

function toItem(text: string, lineNo: number): Item {
  let indent = 0;
  let k = 0;
  for (; k < text.length; k++) {
    const c = text[k];
    if (c === ' ') indent += 1;
    else if (c === '\t') indent += 4;
    else break;
  }
  return { lineNo, indent, content: text.slice(k).replace(/\s+$/, '') };
}

/**
 * 문법상 명령 뒤에는 줄바꿈 없이 다음 문장이 올 수 있다(`<<wait 1>> 안녕`, `<<if $a>> 안녕`).
 * 그런 줄은 같은 줄 번호의 두 항목으로 나눈다. 명령 뒤 #태그·주석은 그대로 둔다.
 */
function splitAfterCommands(items: Item[]): Item[] {
  const out: Item[] = [];
  for (const it of items) {
    let cur = it;
    while (cur.content.startsWith('<<')) {
      const cmd = readCommand(cur.content, 0);
      if (!cmd) break;
      const after = cur.content.slice(cmd.end).trim();
      if (!after || after.startsWith('#') || after.startsWith('//')) break;
      out.push({ ...cur, content: cur.content.slice(0, cmd.end) });
      cur = { lineNo: cur.lineNo, indent: cur.indent, content: after };
    }
    out.push(cur);
  }
  return out;
}

function isBlank(it: Item) {
  return it.content === '' || it.content.startsWith('//');
}

interface BlockResult { stmts: Stmt[]; next: number; stoppedBy?: { keyword: string; item: Item; rest: string } }

/** items[from, to) 를 읽는다. stop 에 든 블록 명령(<<else>> 등)을 만나면 멈춘다. */
function parseBlock(items: Item[], from: number, to: number, stop: Set<string>, ctx: Ctx): BlockResult {
  const stmts: Stmt[] = [];
  let i = from;
  let prevBlankOrNonOption = true;
  while (i < to) {
    const it = items[i]!;
    if (isBlank(it)) { prevBlankOrNonOption = true; i++; continue; }
    const c = it.content;

    if (c.startsWith('->') || c.startsWith('=>')) {
      const isOption = c.startsWith('->');
      // 들여 쓴 다음 줄들이 이 선택지의 본문
      let j = i + 1;
      let lastDeep = i;
      while (j < to) {
        const n = items[j]!;
        if (isBlank(n)) { j++; continue; }
        if (n.indent > it.indent) { lastDeep = j; j++; continue; }
        break;
      }
      const inner = parseBlock(items, i + 1, lastDeep + 1, new Set(), ctx);
      if (inner.stoppedBy) {
        ctx.add('error', 'syntax', inner.stoppedBy.item.lineNo, `<<${inner.stoppedBy.keyword}>> 의 짝이 선택지 본문 안에 없습니다.`);
      }
      const lt = parseLineText(c.slice(2).trimStart(), it.lineNo, ctx);
      const stmt = isOption
        ? { kind: 'option' as const, line: it.lineNo, ...lt, body: inner.stmts, newGroup: prevBlankOrNonOption }
        : { kind: 'lineGroup' as const, line: it.lineNo, ...lt, body: inner.stmts, newGroup: prevBlankOrNonOption };
      stmts.push(stmt);
      prevBlankOrNonOption = false;
      i = lastDeep + 1;
      continue;
    }
    prevBlankOrNonOption = true;

    if (c.startsWith('<<')) {
      const cmd = readCommand(c, 0);
      if (!cmd) {
        ctx.add('error', 'syntax', it.lineNo, '<< 가 >> 로 닫히지 않았습니다.');
        i++; continue;
      }
      const after = c.slice(cmd.end).trim();
      const tags = readTrailingTags(after, it.lineNo, ctx, true);
      const inner = cmd.inner.trim();
      const keyword = /^(\S+)/u.exec(inner)?.[1] ?? '';
      const rest = inner.slice(keyword.length).trim();

      if (tags.length && BLOCK_KEYWORDS.has(keyword)) {
        ctx.add('error', 'syntax', it.lineNo, `<<${keyword}>> 뒤에는 #태그를 붙일 수 없습니다. 태그는 대사 줄이나 일반 명령 뒤에 붙입니다.`);
      }
      if (stop.has(keyword)) return { stmts, next: i + 1, stoppedBy: { keyword, item: it, rest } };

      switch (keyword) {
        case 'if': {
          const clauses: IfClause[] = [];
          let cond: string | undefined = rest;
          let clauseLine = it.lineNo;
          let k = i + 1;
          let closed = false;
          if (!rest) ctx.add('error', 'syntax', it.lineNo, '<<if>> 뒤에 조건이 없습니다.');
          while (true) {
            const r = parseBlock(items, k, to, new Set(['elseif', 'else', 'endif']), ctx);
            clauses.push({ line: clauseLine, condition: cond, body: r.stmts });
            k = r.next;
            if (!r.stoppedBy) break;
            if (r.stoppedBy.keyword === 'endif') { closed = true; break; }
            clauseLine = r.stoppedBy.item.lineNo;
            cond = r.stoppedBy.keyword === 'elseif' ? r.stoppedBy.rest : undefined;
            if (r.stoppedBy.keyword === 'elseif' && !cond) ctx.add('error', 'syntax', clauseLine, '<<elseif>> 뒤에 조건이 없습니다.');
          }
          if (!closed) ctx.add('error', 'syntax', it.lineNo, '<<if>> 가 <<endif>> 로 닫히지 않았습니다.');
          stmts.push({ kind: 'if', line: it.lineNo, clauses });
          i = k; continue;
        }
        case 'once': {
          let cond: string | undefined;
          if (rest) {
            const mm = /^if\s+(.+)$/u.exec(rest);
            if (mm) cond = mm[1]; else ctx.add('error', 'syntax', it.lineNo, '<<once>> 뒤에는 if 조건만 올 수 있습니다.');
          }
          const r = parseBlock(items, i + 1, to, new Set(['else', 'endonce']), ctx);
          let elseBody: Stmt[] = [];
          let k = r.next;
          let closed = r.stoppedBy?.keyword === 'endonce';
          if (r.stoppedBy?.keyword === 'else') {
            const r2 = parseBlock(items, k, to, new Set(['endonce']), ctx);
            elseBody = r2.stmts; k = r2.next; closed = !!r2.stoppedBy;
          }
          if (!closed) ctx.add('error', 'syntax', it.lineNo, '<<once>> 가 <<endonce>> 로 닫히지 않았습니다.');
          stmts.push({ kind: 'once', line: it.lineNo, condition: cond, body: r.stmts, elseBody });
          i = k; continue;
        }
        case 'enum': {
          const cases: string[] = [];
          let k = i + 1;
          let closed = false;
          for (; k < to; k++) {
            const n = items[k]!;
            if (isBlank(n)) continue;
            const cc = readCommand(n.content, 0);
            const w = cc?.inner.trim() ?? '';
            if (w === 'endenum') { closed = true; k++; break; }
            const cm = /^case\s+(\S+)/u.exec(w);
            if (cm) cases.push(cm[1]!);
            else ctx.add('error', 'syntax', n.lineNo, '<<enum>> 안에는 <<case 이름>> 만 올 수 있습니다.');
          }
          if (!closed) ctx.add('error', 'syntax', it.lineNo, '<<enum>> 이 <<endenum>> 으로 닫히지 않았습니다.');
          stmts.push({ kind: 'enum', line: it.lineNo, name: rest, cases });
          i = k; continue;
        }
        case 'set': {
          const mm = new RegExp(`^(\\$${ID_PART})\\s*(=|to|\\+=|-=|\\*=|/=|%=)\\s*(.+)$`, 'u').exec(rest);
          if (!mm) ctx.add('error', 'syntax', it.lineNo, `<<set>> 의 모양이 맞지 않습니다: <<set $이름 = 값>>`);
          else stmts.push({ kind: 'set', line: it.lineNo, variable: mm[1]!, op: mm[2]!, expression: mm[3]!.trim() });
          i++; continue;
        }
        case 'declare': {
          const mm = new RegExp(`^(\\$${ID_PART})\\s*(?:=|to)\\s*(.+?)(?:\\s+as\\s+(${ID_PART}))?$`, 'u').exec(rest);
          if (!mm) ctx.add('error', 'syntax', it.lineNo, `<<declare>> 의 모양이 맞지 않습니다: <<declare $이름 = 값>>`);
          else stmts.push({ kind: 'declare', line: it.lineNo, variable: mm[1]!, expression: mm[2]!.trim(), type: mm[3] });
          i++; continue;
        }
        case 'jump':
        case 'detour': {
          const detour = keyword === 'detour';
          if (/^\{.*\}$/u.test(rest)) stmts.push({ kind: 'jump', line: it.lineNo, detour, expression: rest.slice(1, -1).trim() });
          else if (ID_RE.test(rest)) stmts.push({ kind: 'jump', line: it.lineNo, detour, target: rest });
          else ctx.add('error', 'syntax', it.lineNo, `<<${keyword}>> 뒤에는 노드 제목이 와야 합니다: "${rest}"`);
          i++; continue;
        }
        case 'return':
          if (rest) ctx.add('error', 'syntax', it.lineNo, '<<return>> 뒤에는 아무것도 쓸 수 없습니다.');
          stmts.push({ kind: 'return', line: it.lineNo });
          i++; continue;
        case 'elseif': case 'else': case 'endif': case 'endonce': case 'endenum': case 'case':
          ctx.add('error', 'syntax', it.lineNo, `<<${keyword}>> 의 짝이 되는 여는 명령이 없습니다.`);
          i++; continue;
        case 'local':
          ctx.add('warning', 'syntax', it.lineNo, '<<local>> 은 이 도구가 아직 읽지 못합니다.');
          i++; continue;
        default: {
          if (!keyword) { ctx.add('error', 'syntax', it.lineNo, '빈 명령 << >> 입니다.'); i++; continue; }
          stmts.push({ kind: 'command', line: it.lineNo, name: keyword, args: rest, raw: c, tags });
          i++; continue;
        }
      }
    }

    if (c.startsWith('#')) {
      ctx.add('error', 'syntax', it.lineNo, '줄 머리의 # 는 태그로 읽혀서 대사가 빈 줄이 됩니다. 글자 # 를 쓰려면 \\# 로 씁니다.');
      i++; continue;
    }

    const lt = parseLineText(c, it.lineNo, ctx);
    stmts.push({ kind: 'line', line: it.lineNo, ...lt });
    i++;
  }
  return { stmts, next: i };
}

/** 명령 안 전체가 표현식으로 읽히는 키워드(문자열 "…" 안의 >> 는 명령 끝이 아니다) */
const EXPRESSION_COMMANDS = new Set(['if', 'elseif', 'set', 'declare', 'case', 'once']);

/**
 * s[from] 이 '<<' 일 때 짝 '>>' 까지 읽는다.
 * 일반 명령의 글(COMMAND_TEXT)에서는 " 가 특별하지 않고, {…} 표현식과 표현식 키워드 안에서만 문자열로 본다.
 */
function readCommand(s: string, from: number): { inner: string; end: number } | undefined {
  if (!s.startsWith('<<', from)) return undefined;
  const kw = /^\s*([^\s>{]+)/u.exec(s.slice(from + 2))?.[1] ?? '';
  const exprMode = EXPRESSION_COMMANDS.has(kw);
  let k = from + 2;
  let depth = 0;
  let inStr = false;
  for (; k < s.length; k++) {
    const ch = s[k];
    if (inStr) {
      if (ch === '\\') { k++; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"' && (exprMode || depth > 0)) { inStr = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '>' && s[k + 1] === '>' && depth === 0) {
      return { inner: s.slice(from + 2, k), end: k + 2 };
    }
  }
  return undefined;
}

/** 대사 줄 하나(화자·대사·표현식·조건·태그)를 읽는다. */
export function parseLineText(content: string, lineNo: number, ctx: Ctx): LineText {
  let text = '';
  const expressions: string[] = [];
  let colonAt = -1;          // text 안에서 처음 나온 (막지 않은) 콜론 위치
  let exprBeforeColon = false;
  let k = 0;
  let tailStart = -1;

  while (k < content.length) {
    const ch = content[k]!;
    if (ch === '\\') {
      const nx = content[k + 1];
      if (nx === undefined) { k++; continue; }
      if ('\\<>{}#/'.includes(nx)) { text += nx; k += 2; continue; }
      if (nx === '[' || nx === ']' || nx === ':') { text += '\\' + nx; k += 2; continue; }
      ctx.add('error', 'syntax', lineNo, `\\${nx} 는 막을 수 없는 글자입니다.`);
      text += nx; k += 2; continue;
    }
    if (ch === '/' && content[k + 1] === '/') break; // 주석
    if (ch === '{') {
      const close = findExprEnd(content, k + 1);
      if (close < 0) {
        ctx.add('error', 'syntax', lineNo, '{ 가 } 로 닫히지 않았습니다. 글자 { 를 쓰려면 \\{ 로 씁니다.');
        text += content.slice(k); k = content.length; break;
      }
      const ex = content.slice(k + 1, close).trim();
      expressions.push(ex);
      if (colonAt < 0) exprBeforeColon = true;
      text += `{${ex}}`;
      k = close + 1; continue;
    }
    if (ch === '#' || (ch === '<' && content[k + 1] === '<')) { tailStart = k; break; }
    if (ch === ':' && colonAt < 0) colonAt = text.length;
    text += ch; k++;
  }

  const tags: string[] = [];
  let condition: string | undefined;
  if (tailStart >= 0) {
    let tail = content.slice(tailStart);
    while (tail.length) {
      tail = tail.trimStart();
      if (!tail || tail.startsWith('//')) break;
      if (tail.startsWith('<<')) {
        const cmd = readCommand(tail, 0);
        if (!cmd) { ctx.add('error', 'syntax', lineNo, '줄 끝 << 가 >> 로 닫히지 않았습니다.'); break; }
        const inner = cmd.inner.trim();
        const mm = /^if\s+(.+)$/u.exec(inner);
        if (tags.length) ctx.add('error', 'syntax', lineNo, '줄 끝 조건 <<if …>> 은 #태그보다 앞에 씁니다.');
        else if (condition !== undefined) ctx.add('error', 'syntax', lineNo, '대사 줄 하나에는 조건을 하나만 붙일 수 있습니다.');
        if (mm) condition ??= mm[1]!.trim();
        else if (/^once\b/u.test(inner)) condition ??= inner;
        else ctx.add('error', 'syntax', lineNo, `대사 줄 끝에는 <<if 조건>> 만 붙일 수 있습니다: <<${inner}>>`);
        tail = tail.slice(cmd.end); continue;
      }
      if (tail.startsWith('#')) {
        const mm = /^#([^\s#$<]+)/u.exec(tail);
        if (!mm) { ctx.add('error', 'syntax', lineNo, '# 뒤에 태그 이름이 없습니다. 글자 # 를 쓰려면 \\# 로 씁니다.'); break; }
        tags.push(mm[1]!); tail = tail.slice(mm[0].length); continue;
      }
      ctx.add('error', 'syntax', lineNo, `태그나 조건 뒤에 대사가 이어집니다: "${tail}". 대사 안의 # 는 \\# 로 씁니다.`);
      break;
    }
  }

  text = text.trim();
  let speaker: string | undefined;
  let body = text;
  if (colonAt > 0) {
    const name = text.slice(0, colonAt).trim();
    if (name && !name.includes('[')) {
      speaker = name;
      body = text.slice(colonAt + 1).trim();

    }
  }
  return { raw: content.trim(), speaker, text: body, expressions, tags, condition };
}

function findExprEnd(s: string, from: number): number {
  let inStr = false;
  for (let k = from; k < s.length; k++) {
    const ch = s[k];
    if (inStr) { if (ch === '\\') { k++; continue; } if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '}') return k;
  }
  return -1;
}

function readTrailingTags(after: string, lineNo: number, ctx: Ctx, _forCommand: boolean): string[] {
  const tags: string[] = [];
  let t = after;
  while (t.length) {
    t = t.trimStart();
    if (!t || t.startsWith('//')) break;
    const mm = /^#([^\s#$<]+)/u.exec(t);
    if (!mm) { ctx.add('error', 'syntax', lineNo, `명령 뒤에 알 수 없는 글이 있습니다: "${t}"`); break; }
    tags.push(mm[1]!); t = t.slice(mm[0].length);
  }
  return tags;
}

/** 표현식에서 $변수 이름을 뽑는다(문자열 안은 뺀다). */
export function variablesIn(expr: string): string[] {
  const noStr = expr.replace(/"(?:[^"\\]|\\.)*"/gu, '""');
  return [...noStr.matchAll(VAR_IN_EXPR_RE)].map((m) => m[0]);
}

/** 문장 나무를 모두 돈다. */
export function walk(stmts: Stmt[], fn: (s: Stmt) => void) {
  for (const s of stmts) {
    fn(s);
    switch (s.kind) {
      case 'option': case 'lineGroup': walk(s.body, fn); break;
      case 'if': for (const c of s.clauses) walk(c.body, fn); break;
      case 'once': walk(s.body, fn); walk(s.elseBody, fn); break;
      default: break;
    }
  }
}

export { BLOCK_KEYWORDS };
