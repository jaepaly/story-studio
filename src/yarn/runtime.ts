// 미리 돌려 보기: 읽어 둔 Yarn 문장 나무(ast.ts)를 한 걸음씩 실행한다.
// 브라우저에서도 돌아야 하므로 Node API 를 쓰지 않는다.
// 공식 Yarn Spinner 가상 기계를 대신하지 않는다. 집필 중 흐름을 확인할 만큼만 흉내 낸다.

import type { Stmt, YarnFile, YarnNode, LineText } from './ast.js';

export type Value = number | string | boolean;

/** 실행 중 생긴 문제. 화면에 빨갛게 보여 준다. */
export class YarnRuntimeError extends Error {}

// ---------------- 표현식 ----------------

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'var'; v: string }
  | { t: 'id'; v: string }
  | { t: 'op'; v: string };

/** 글자 단어로 쓰는 연산자 → 기호 */
const WORD_OPS: Record<string, string> = {
  is: '==', eq: '==', neq: '!=', lt: '<', gt: '>', lte: '<=', gte: '>=',
  and: '&&', or: '||', xor: '^', not: '!',
};
const SYMBOL_OPS = ['==', '!=', '<=', '>=', '&&', '||', '<', '>', '+', '-', '*', '/', '%', '!', '^', '(', ')', ','];
const ID_START = /[\p{L}_]/u;
const ID_CHAR = /[\p{L}\p{N}\p{M}_.]/u;

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let k = 0;
  while (k < src.length) {
    const ch = src[k]!;
    if (/\s/u.test(ch)) { k++; continue; }
    if (ch === '"') {
      let s = '';
      k++;
      while (k < src.length && src[k] !== '"') {
        if (src[k] === '\\' && k + 1 < src.length) { s += src[k + 1]; k += 2; continue; }
        s += src[k]; k++;
      }
      if (k >= src.length) throw new YarnRuntimeError(`따옴표 " 가 닫히지 않았습니다: ${src}`);
      k++;
      out.push({ t: 'str', v: s });
      continue;
    }
    if (/[0-9]/u.test(ch) || (ch === '.' && /[0-9]/u.test(src[k + 1] ?? ''))) {
      const m = /^[0-9]*\.?[0-9]+|^[0-9]+/u.exec(src.slice(k))!;
      out.push({ t: 'num', v: Number(m[0]) });
      k += m[0].length;
      continue;
    }
    if (ch === '$') {
      let j = k + 1;
      while (j < src.length && /[\p{L}\p{N}\p{M}_]/u.test(src[j]!)) j++;
      if (j === k + 1) throw new YarnRuntimeError(`$ 뒤에 변수 이름이 없습니다: ${src}`);
      out.push({ t: 'var', v: src.slice(k, j) });
      k = j;
      continue;
    }
    if (ID_START.test(ch) || ch === '.') {
      let j = k + 1;
      while (j < src.length && ID_CHAR.test(src[j]!)) j++;
      const word = src.slice(k, j);
      k = j;
      if (WORD_OPS[word]) out.push({ t: 'op', v: WORD_OPS[word]! });
      else if (word === 'true' || word === 'false') out.push({ t: 'id', v: word });
      else out.push({ t: 'id', v: word });
      continue;
    }
    const op = SYMBOL_OPS.find((o) => src.startsWith(o, k));
    if (!op) throw new YarnRuntimeError(`표현식에 알 수 없는 글자 "${ch}" 가 있습니다: ${src}`);
    out.push({ t: 'op', v: op });
    k += op.length;
  }
  return out;
}

type Expr =
  | { k: 'lit'; v: Value }
  | { k: 'var'; name: string }
  | { k: 'call'; name: string; args: Expr[] }
  | { k: 'un'; op: string; e: Expr }
  | { k: 'bin'; op: string; a: Expr; b: Expr };

/**
 * 우선순위는 공식 문법(YarnSpinnerParser.g4)을 따른다.
 * 높은 것부터: 단항(- !) > * / % > + - > 비교 > 같음 > and/or/xor(같은 단계, 왼쪽부터)
 */
const LEVELS: string[][] = [
  ['&&', '||', '^'],
  ['==', '!='],
  ['<', '>', '<=', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];

export function parseExpression(src: string): Expr {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => { const t = toks[p]; return t?.t === 'op' && t.v === v; };
  const expect = (v: string) => {
    if (!isOp(v)) throw new YarnRuntimeError(`표현식에서 "${v}" 가 있어야 할 자리입니다: ${src}`);
    p++;
  };
  const level = (n: number): Expr => {
    if (n >= LEVELS.length) return unary();
    let a = level(n + 1);
    while (true) {
      const t = peek();
      if (t?.t === 'op' && LEVELS[n]!.includes(t.v)) { p++; a = { k: 'bin', op: t.v, a, b: level(n + 1) }; }
      else return a;
    }
  };
  const unary = (): Expr => {
    if (isOp('-')) { p++; return { k: 'un', op: '-', e: unary() }; }
    if (isOp('!')) { p++; return { k: 'un', op: '!', e: unary() }; }
    return primary();
  };
  const primary = (): Expr => {
    const t = peek();
    if (!t) throw new YarnRuntimeError(`표현식이 중간에 끝났습니다: ${src}`);
    p++;
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'var') return { k: 'var', name: t.v };
    if (t.t === 'id') {
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (isOp('(')) {
        p++;
        const args: Expr[] = [];
        if (!isOp(')')) {
          while (true) { args.push(level(0)); if (isOp(',')) { p++; continue; } break; }
        }
        expect(')');
        return { k: 'call', name: t.v, args };
      }
      // 열거형 값(Enum.Case, .Case)은 글자 그대로 다룬다
      return { k: 'lit', v: t.v };
    }
    if (t.v === '(') { const e = level(0); expect(')'); return e; }
    throw new YarnRuntimeError(`표현식에서 "${t.v}" 가 올 자리가 아닙니다: ${src}`);
  };
  const e = level(0);
  if (p < toks.length) throw new YarnRuntimeError(`표현식 끝에 남는 글이 있습니다: ${src}`);
  return e;
}

export interface EvalEnv {
  getVar(name: string): Value;
  call(name: string, args: Value[]): Value;
}

function typeName(v: Value) { return typeof v === 'number' ? '숫자' : typeof v === 'string' ? '글' : '참거짓'; }

function num(v: Value, op: string): number {
  if (typeof v !== 'number') throw new YarnRuntimeError(`"${op}" 는 숫자에만 쓸 수 있는데 ${typeName(v)}(${displayValue(v)})가 왔습니다.`);
  return v;
}
function bool(v: Value, op: string): boolean {
  if (typeof v !== 'boolean') throw new YarnRuntimeError(`"${op}" 는 참거짓에만 쓸 수 있는데 ${typeName(v)}(${displayValue(v)})가 왔습니다.`);
  return v;
}

export function evaluate(e: Expr, env: EvalEnv): Value {
  switch (e.k) {
    case 'lit': return e.v;
    case 'var': return env.getVar(e.name);
    case 'call': return env.call(e.name, e.args.map((a) => evaluate(a, env)));
    case 'un': {
      const v = evaluate(e.e, env);
      return e.op === '-' ? -num(v, '-') : !bool(v, 'not');
    }
    case 'bin': {
      const { op } = e;
      // and/or 는 앞쪽만으로 정해지면 뒤를 보지 않는다
      if (op === '&&') return bool(evaluate(e.a, env), 'and') && bool(evaluate(e.b, env), 'and');
      if (op === '||') return bool(evaluate(e.a, env), 'or') || bool(evaluate(e.b, env), 'or');
      const a = evaluate(e.a, env);
      const b = evaluate(e.b, env);
      switch (op) {
        case '^': return bool(a, 'xor') !== bool(b, 'xor');
        case '==': return a === b;
        case '!=': return a !== b;
        case '+':
          if (typeof a === 'string' || typeof b === 'string') return displayValue(a) + displayValue(b);
          return num(a, '+') + num(b, '+');
        case '-': return num(a, '-') - num(b, '-');
        case '*': return num(a, '*') * num(b, '*');
        case '/': {
          if (num(b, '/') === 0) throw new YarnRuntimeError('0 으로 나눴습니다.');
          return num(a, '/') / (b as number);
        }
        case '%': {
          if (num(b, '%') === 0) throw new YarnRuntimeError('0 으로 나머지를 구했습니다.');
          return num(a, '%') % (b as number);
        }
        case '<': return num(a, '<') < num(b, '<');
        case '>': return num(a, '>') > num(b, '>');
        case '<=': return num(a, '<=') <= num(b, '<=');
        case '>=': return num(a, '>=') >= num(b, '>=');
        default: throw new YarnRuntimeError(`알 수 없는 연산자 ${op}`);
      }
    }
  }
}

/** 화면·대사에 넣을 때의 글자. 참거짓은 Yarn Spinner(C#)처럼 True/False 로 보인다. */
export function displayValue(v: Value): string {
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6);
  return v;
}

/** 화면 입력칸의 글을 값으로. "따옴표" 는 늘 글, true/false 는 참거짓, 숫자 모양은 숫자. like 가 있으면 그 종류에 맞춘다. */
export function parseInputValue(raw: string, like?: Value): Value {
  const s = raw.trim();
  if (/^".*"$/su.test(s)) return s.slice(1, -1);
  if (typeof like === 'string') return raw;
  if (typeof like === 'boolean') return /^(true|참|1)$/iu.test(s);
  if (typeof like === 'number') { const n = Number(s); return Number.isFinite(n) && s !== '' ? n : 0; }
  if (/^(true|false)$/iu.test(s)) return s.toLowerCase() === 'true';
  if (s !== '' && Number.isFinite(Number(s))) return Number(s);
  return raw;
}

// ---------------- 실행기 ----------------

export interface Source { file: string; line: number; node: string }

export interface RunOption extends Source {
  index: number;
  speaker?: string;
  text: string;
  available: boolean;
  /** 조건 원문 */
  condition?: string;
  tags: string[];
  /** 조건을 계산하다 생긴 문제 */
  error?: string;
}

export type RunEvent =
  | ({ type: 'line'; speaker?: string; text: string; tags: string[] } & Source)
  | ({ type: 'options'; options: RunOption[] } & Source)
  | ({ type: 'command'; name: string; args: string; raw: string; /** 설정 '명령' 에 있는가(설정이 비면 늘 참) */ known: boolean } & Source)
  | ({ type: 'error'; message: string; /** 더 진행할 수 없는가 */ fatal: boolean } & Source)
  | ({ type: 'end' } & Partial<Source>);

export interface RunnerOptions {
  /** 시작 노드. 비우면 첫 파일의 첫 노드 */
  start?: string;
  /** 처음 값(선언값을 덮는다). 게임변수를 화면에서 넣을 때 */
  vars?: Record<string, Value>;
  /** 무작위 씨앗. 같은 씨앗이면 같은 결과 */
  seed?: number;
  /** 게임에 만들어 둔 명령 이름(설정 '명령'). 비우면 모든 명령을 아는 것으로 본다 */
  commands?: string[];
}

interface Block { stmts: Stmt[]; i: number }
interface Frame { file: string; node: YarnNode; blocks: Block[] }

/** 무작위 수(mulberry32). 씨앗이 같으면 같은 순서가 나온다. */
function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 한 번 next() 로 이벤트 없이 돌 수 있는 최대 걸음. 넘으면 끝없는 반복으로 본다. */
const MAX_SILENT_STEPS = 10000;

export class Runner {
  private nodes = new Map<string, { file: string; node: YarnNode }>();
  private vars = new Map<string, Value>();
  private visits = new Map<string, number>();
  private seen = new Set<string>();
  private stack: Frame[] = [];
  private queue: RunEvent[] = [];
  private pending?: { event: Extract<RunEvent, { type: 'options' }>; bodies: Stmt[][]; once: (string | undefined)[] };
  private done = false;
  private rng: () => number;
  private commands?: Set<string>;
  /** 선언된 변수와 처음 값 */
  readonly declared = new Map<string, Value>();

  constructor(files: YarnFile[], opts: RunnerOptions = {}) {
    for (const f of files) {
      for (const n of f.nodes) if (!this.nodes.has(n.title)) this.nodes.set(n.title, { file: f.path, node: n });
    }
    this.rng = makeRng(opts.seed ?? 1);
    this.commands = opts.commands?.length ? new Set(opts.commands) : undefined;

    // <<declare>> 는 어느 노드에 있든 시작할 때 모두 적용된다(공식 동작과 같음)
    for (const f of files) for (const n of f.nodes) {
      walkAll(n.body, (s) => {
        if (s.kind !== 'declare' || this.declared.has(s.variable)) return;
        try {
          const v = evaluate(parseExpression(s.expression), { getVar: () => { throw new YarnRuntimeError('선언값에는 다른 변수를 쓸 수 없습니다.'); }, call: (name, args) => this.callFunction(name, args) });
          this.declared.set(s.variable, v);
        } catch (e) {
          this.queue.push({ type: 'error', message: `${s.variable} 선언값: ${(e as Error).message}`, fatal: false, file: f.path, line: s.line, node: n.title });
        }
      });
    }
    for (const [k, v] of this.declared) this.vars.set(k, v);
    for (const [k, v] of Object.entries(opts.vars ?? {})) this.vars.set(k, v);

    const start = opts.start ?? files.find((f) => f.nodes.length)?.nodes[0]?.title;
    const target = start ? this.nodes.get(start) : undefined;
    if (!target) {
      this.queue.push({ type: 'error', message: start ? `시작 노드 "${start}" 가 없습니다.` : '노드가 하나도 없습니다.', fatal: true, file: '', line: 0, node: start ?? '' });
      this.done = true;
    } else {
      this.stack.push({ file: target.file, node: target.node, blocks: [{ stmts: target.node.body, i: 0 }] });
    }
  }

  /** 지금 변수 값들 */
  variables(): Record<string, Value> { return Object.fromEntries(this.vars); }
  setVar(name: string, value: Value) { this.vars.set(name, value); }
  /** 노드를 몇 번 다 지나갔는지 */
  visitCount(title: string) { return this.visits.get(title) ?? 0; }
  get finished() { return this.done && !this.queue.length; }
  /** 선택을 기다리는 중인가 */
  get waitingForChoice() { return !!this.pending; }
  /** 지금 있는 노드 */
  get currentNode(): string | undefined { return this.stack[this.stack.length - 1]?.node.title; }

  /** 다음 이벤트 하나. 선택을 기다리는 중이면 같은 선택지를 다시 돌려준다. */
  next(): RunEvent {
    if (this.queue.length) return this.queue.shift()!;
    if (this.pending) return this.pending.event;
    let steps = 0;
    while (!this.done) {
      if (++steps > MAX_SILENT_STEPS) {
        const top = this.stack[this.stack.length - 1];
        this.done = true;
        return { type: 'error', message: '대사나 선택지 없이 같은 곳을 끝없이 도는 것 같습니다. 멈췄습니다.', fatal: true, file: top?.file ?? '', line: top?.node.line ?? 0, node: top?.node.title ?? '' };
      }
      this.step();
      if (this.queue.length) return this.queue.shift()!;
      const p = this.pending as Runner['pending'];
      if (p) return p.event;
    }
    return { type: 'end' };
  }

  /** 선택지 고르기. index 는 options 이벤트의 순번 */
  choose(index: number) {
    const p = this.pending;
    if (!p) throw new YarnRuntimeError('지금은 고를 선택지가 없습니다.');
    const o = p.event.options[index];
    if (!o) throw new YarnRuntimeError(`${index}번 선택지가 없습니다.`);
    if (!o.available) throw new YarnRuntimeError('조건이 맞지 않아 고를 수 없는 선택지입니다.');
    const key = p.once[index];
    if (key) this.seen.add(key);
    this.pending = undefined;
    const top = this.stack[this.stack.length - 1];
    if (top && p.bodies[index]!.length) top.blocks.push({ stmts: p.bodies[index]!, i: 0 });
  }

  // ---- 안쪽 ----

  private emit(e: RunEvent) { this.queue.push(e); }

  private error(frame: Frame, line: number, message: string, fatal = false) {
    this.emit({ type: 'error', message, fatal, file: frame.file, line, node: frame.node.title });
    if (fatal) { this.done = true; this.stack = []; this.pending = undefined; }
  }

  private env(): EvalEnv {
    return {
      getVar: (name) => {
        const v = this.vars.get(name);
        if (v === undefined) throw new YarnRuntimeError(`${name} 에 값이 없습니다. 선언(<<declare>>)하거나, 게임변수라면 왼쪽 칸에 값을 넣으세요.`);
        return v;
      },
      call: (name, args) => this.callFunction(name, args),
    };
  }

  private eval(src: string): Value { return evaluate(parseExpression(src), this.env()); }

  private evalBool(src: string): boolean {
    const v = this.eval(src);
    if (typeof v !== 'boolean') throw new YarnRuntimeError(`조건 "${src}" 의 값이 참거짓이 아닙니다(${displayValue(v)}).`);
    return v;
  }

  private callFunction(name: string, args: Value[]): Value {
    const need = (n: number) => { if (args.length !== n) throw new YarnRuntimeError(`${name}() 에는 값이 ${n}개 필요합니다(${args.length}개 받음).`); };
    const n = (i: number) => num(args[i]!, name);
    switch (name) {
      case 'visited': case 'visited_count': {
        need(1);
        const t = args[0]!;
        if (typeof t !== 'string') throw new YarnRuntimeError(`${name}() 에는 노드 제목을 "따옴표" 로 넣습니다.`);
        if (!this.nodes.has(t)) throw new YarnRuntimeError(`${name}("${t}"): 그런 노드가 없습니다.`);
        const c = this.visits.get(t) ?? 0;
        return name === 'visited' ? c > 0 : c;
      }
      case 'random': need(0); return this.rng();
      case 'random_range': { need(2); const a = Math.ceil(n(0)); const b = Math.floor(n(1)); return a + Math.floor(this.rng() * (b - a + 1)); }
      case 'random_range_float': { need(2); return n(0) + this.rng() * (n(1) - n(0)); }
      case 'dice': { need(1); return 1 + Math.floor(this.rng() * Math.floor(n(0))); }
      case 'round': need(1); return Math.round(n(0));
      case 'round_places': { need(2); const f = 10 ** n(1); return Math.round(n(0) * f) / f; }
      case 'floor': need(1); return Math.floor(n(0));
      case 'ceil': need(1); return Math.ceil(n(0));
      case 'int': need(1); return Math.trunc(n(0));
      case 'decimal': need(1); return n(0) - Math.trunc(n(0));
      case 'inc': need(1); return Number.isInteger(n(0)) ? n(0) + 1 : Math.ceil(n(0));
      case 'dec': need(1); return Number.isInteger(n(0)) ? n(0) - 1 : Math.floor(n(0));
      case 'min': need(2); return Math.min(n(0), n(1));
      case 'max': need(2); return Math.max(n(0), n(1));
      case 'string': case 'format_invariant': need(1); return displayValue(args[0]!);
      case 'number': {
        need(1);
        const v = args[0]!;
        if (typeof v === 'boolean') return v ? 1 : 0;
        const x = Number(v);
        if (typeof v === 'string' && (v.trim() === '' || !Number.isFinite(x))) throw new YarnRuntimeError(`number("${v}"): 숫자로 바꿀 수 없습니다.`);
        return x;
      }
      case 'bool': {
        need(1);
        const v = args[0]!;
        if (typeof v === 'number') return v !== 0;
        if (typeof v === 'string') return /^true$/iu.test(v.trim());
        return v;
      }
      default:
        throw new YarnRuntimeError(`${name}() 는 이 미리보기가 모르는 함수입니다. 게임(C#)에 만든 함수라면 게임에서 확인하세요.`);
    }
  }

  /** 대사 안 {표현식} 을 값으로 바꾼다. 문제가 있으면 그 자리를 {?} 로 둔다. */
  private substitute(frame: Frame, lt: LineText, line: number): { speaker?: string; text: string } {
    const exprs = [...lt.expressions];
    const fill = (s: string) => {
      let out = '';
      let k = 0;
      while (exprs.length) {
        const ex = exprs[0]!;
        const at = s.indexOf(`{${ex}}`, k);
        if (at < 0) break;
        exprs.shift();
        let v: string;
        try { v = displayValue(this.eval(ex)); } catch (e) { this.error(frame, line, `{${ex}}: ${(e as Error).message}`); v = '{?}'; }
        out += s.slice(k, at) + v;
        k = at + ex.length + 2;
      }
      return (out + s.slice(k)).replace(/\\([[\]:])/gu, '$1');
    };
    const speaker = lt.speaker !== undefined ? fill(lt.speaker) : undefined;
    return { speaker, text: fill(lt.text) };
  }

  /** 줄 끝 조건(<<if …>>, <<once>>, <<once if …>>). 통과하면 once 기록 열쇠도 준다. */
  private lineCondition(frame: Frame, cond: string | undefined, line: number): { ok: boolean; onceKey?: string; error?: string } {
    if (!cond) return { ok: true };
    let rest = cond;
    let onceKey: string | undefined;
    const m = /^once\b\s*(?:if\s+(.*))?$/su.exec(cond);
    if (m) {
      onceKey = `${frame.file}:${line}`;
      if (this.seen.has(onceKey)) return { ok: false };
      rest = m[1] ?? '';
      if (!rest) return { ok: true, onceKey };
    }
    try { return { ok: this.evalBool(rest), onceKey }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  }

  private leaveNode(frame: Frame) {
    const t = frame.node.title;
    this.visits.set(t, (this.visits.get(t) ?? 0) + 1);
  }

  private step() {
    const frame = this.stack[this.stack.length - 1];
    if (!frame) { this.done = true; return; }
    const block = frame.blocks[frame.blocks.length - 1];
    if (!block) {
      // 노드 끝: 다녀오기 중이면 부른 곳으로 돌아간다
      this.leaveNode(frame);
      this.stack.pop();
      if (!this.stack.length) this.done = true;
      return;
    }
    if (block.i >= block.stmts.length) { frame.blocks.pop(); return; }
    const s = block.stmts[block.i++]!;
    const src = { file: frame.file, line: s.line, node: frame.node.title };

    switch (s.kind) {
      case 'line': {
        const c = this.lineCondition(frame, s.condition, s.line);
        if (c.error) this.error(frame, s.line, `조건 "${s.condition}": ${c.error}`);
        if (!c.ok) return;
        if (c.onceKey) this.seen.add(c.onceKey);
        const t = this.substitute(frame, s, s.line);
        this.emit({ type: 'line', ...t, tags: s.tags, ...src });
        return;
      }
      case 'option': {
        const group = [s];
        while (block.i < block.stmts.length) {
          const n = block.stmts[block.i]!;
          if (n.kind !== 'option' || n.newGroup) break;
          group.push(n); block.i++;
        }
        const options: RunOption[] = [];
        const once: (string | undefined)[] = [];
        group.forEach((o, index) => {
          const c = this.lineCondition(frame, o.condition, o.line);
          const t = this.substitute(frame, o, o.line);
          options.push({ index, ...t, available: c.ok, condition: o.condition, tags: o.tags, error: c.error, file: frame.file, line: o.line, node: frame.node.title });
          once.push(c.onceKey);
        });
        // 고를 수 있는 것이 하나도 없으면 공식 동작처럼 건너뛴다
        if (!options.some((o) => o.available)) return;
        this.pending = { event: { type: 'options', options, ...src }, bodies: group.map((o) => o.body), once };
        return;
      }
      case 'lineGroup': {
        const group = [s];
        while (block.i < block.stmts.length) {
          const n = block.stmts[block.i]!;
          if (n.kind !== 'lineGroup' || n.newGroup) break;
          group.push(n); block.i++;
        }
        const ok: { stmt: typeof s; onceKey?: string }[] = [];
        for (const g of group) {
          const c = this.lineCondition(frame, g.condition, g.line);
          if (c.error) this.error(frame, g.line, `조건 "${g.condition}": ${c.error}`);
          if (c.ok) ok.push({ stmt: g, onceKey: c.onceKey });
        }
        if (!ok.length) return;
        const pick = ok[Math.floor(this.rng() * ok.length)]!;
        if (pick.onceKey) this.seen.add(pick.onceKey);
        if (pick.stmt.body.length) frame.blocks.push({ stmts: pick.stmt.body, i: 0 });
        const t = this.substitute(frame, pick.stmt, pick.stmt.line);
        this.emit({ type: 'line', ...t, tags: pick.stmt.tags, ...src, line: pick.stmt.line });
        return;
      }
      case 'if': {
        for (const c of s.clauses) {
          let ok = true;
          if (c.condition !== undefined) {
            try { ok = this.evalBool(c.condition); } catch (e) {
              this.error(frame, c.line, `조건 "${c.condition}": ${(e as Error).message} 이 묶음은 건너뜁니다.`);
              return;
            }
          }
          if (ok) { if (c.body.length) frame.blocks.push({ stmts: c.body, i: 0 }); return; }
        }
        return;
      }
      case 'once': {
        const key = `${frame.file}:${s.line}`;
        let ok = !this.seen.has(key);
        if (ok && s.condition) {
          try { ok = this.evalBool(s.condition); } catch (e) { this.error(frame, s.line, `조건 "${s.condition}": ${(e as Error).message}`); ok = false; }
        }
        if (ok) { this.seen.add(key); frame.blocks.push({ stmts: s.body, i: 0 }); }
        else if (s.elseBody.length) frame.blocks.push({ stmts: s.elseBody, i: 0 });
        return;
      }
      case 'set': {
        try {
          const v = this.eval(s.expression);
          if (s.op === '=' || s.op === 'to') { this.vars.set(s.variable, v); return; }
          const cur = this.env().getVar(s.variable);
          const op = s.op.slice(0, 1);
          this.vars.set(s.variable, evaluate({ k: 'bin', op, a: { k: 'lit', v: cur }, b: { k: 'lit', v } }, this.env()));
        } catch (e) {
          this.error(frame, s.line, `<<set ${s.variable} ${s.op} ${s.expression}>>: ${(e as Error).message}`);
        }
        return;
      }
      case 'declare': case 'enum':
        return; // 시작할 때 이미 적용
      case 'jump': {
        let target = s.target;
        if (!target) {
          try { target = displayValue(this.eval(s.expression ?? '')); } catch (e) {
            this.error(frame, s.line, `넘어갈 노드를 계산하지 못했습니다: ${(e as Error).message}`, true);
            return;
          }
        }
        const to = this.nodes.get(target);
        if (!to) { this.error(frame, s.line, `노드 "${target}" 가 없습니다.`, true); return; }
        const next: Frame = { file: to.file, node: to.node, blocks: [{ stmts: to.node.body, i: 0 }] };
        if (s.detour) { this.stack.push(next); return; }
        this.leaveNode(frame);
        this.stack[this.stack.length - 1] = next;
        return;
      }
      case 'return': {
        this.leaveNode(frame);
        this.stack.pop();
        if (!this.stack.length) this.done = true;
        return;
      }
      case 'command': {
        if (s.name === 'stop') {
          this.leaveNode(frame);
          this.stack = []; this.done = true;
          return;
        }
        if (s.name === 'wait') return;
        let args = s.args;
        try { args = this.fillBraces(s.args); } catch (e) { this.error(frame, s.line, `<<${s.name}>> 의 {표현식}: ${(e as Error).message}`); }
        this.emit({ type: 'command', name: s.name, args, raw: s.raw, known: !this.commands || this.commands.has(s.name), ...src });
        return;
      }
    }
  }

  /** 명령 글 안 {표현식} 을 값으로 */
  private fillBraces(s: string): string {
    let out = '';
    let k = 0;
    while (k < s.length) {
      const at = s.indexOf('{', k);
      if (at < 0) break;
      let j = at + 1;
      let inStr = false;
      for (; j < s.length; j++) {
        const ch = s[j];
        if (inStr) { if (ch === '\\') j++; else if (ch === '"') inStr = false; continue; }
        if (ch === '"') inStr = true;
        else if (ch === '}') break;
      }
      if (j >= s.length) break;
      out += s.slice(k, at) + displayValue(this.eval(s.slice(at + 1, j)));
      k = j + 1;
    }
    return out + s.slice(k);
  }
}

function walkAll(stmts: Stmt[], fn: (s: Stmt) => void) {
  for (const s of stmts) {
    fn(s);
    if (s.kind === 'option' || s.kind === 'lineGroup') walkAll(s.body, fn);
    else if (s.kind === 'if') for (const c of s.clauses) walkAll(c.body, fn);
    else if (s.kind === 'once') { walkAll(s.body, fn); walkAll(s.elseBody, fn); }
  }
}

// ---------------- 한 판 기록(화면용) ----------------

/** 기록 한 칸. 선택지 칸에는 고른 순번이 붙는다. */
export type LogEntry = RunEvent & { chosen?: number };

/**
 * 한 판을 돌리며 지나온 이벤트를 기록한다. 되돌리기는 같은 씨앗·같은 선택으로 처음부터 다시 돌려
 * 기록을 한 칸 짧게 만드는 식이다(실행기는 같은 입력이면 늘 같은 결과).
 */
export class Playthrough {
  runner: Runner;
  log: LogEntry[] = [];

  constructor(private files: YarnFile[], private opts: RunnerOptions) {
    this.runner = new Runner(files, opts);
  }

  get last(): LogEntry | undefined { return this.log[this.log.length - 1]; }
  /** 선택을 기다리는가 */
  get awaitingChoice() { const l = this.last; return l?.type === 'options' && l.chosen === undefined; }
  get ended() { const l = this.last; return l?.type === 'end' || (l?.type === 'error' && l.fatal); }

  /**
   * 다음 멈출 곳까지 돌린다. 선택지·명령·끝에서 멈추고, stepLines 면 대사마다 멈춘다.
   * 명령 다음에서 부르면 그 명령을 지나 계속한다.
   */
  advance(stepLines = false) {
    if (this.awaitingChoice || this.ended) return;
    while (true) {
      const ev = this.runner.next();
      this.log.push(ev);
      if (ev.type === 'options' || ev.type === 'command' || ev.type === 'end') return;
      if (ev.type === 'error' && ev.fatal) return;
      if (ev.type === 'line' && stepLines) return;
    }
  }

  choose(index: number) {
    const l = this.last;
    if (l?.type !== 'options' || l.chosen !== undefined) return;
    this.runner.choose(index);
    l.chosen = index;
  }

  /** 지금까지 고른 선택 순번들 */
  choices(): number[] {
    return this.log.flatMap((e) => (e.type === 'options' && e.chosen !== undefined ? [e.chosen] : []));
  }

  /** 기록을 length 칸까지만 남긴 새 판(같은 씨앗·같은 선택으로 다시 돌림) */
  static replay(files: YarnFile[], opts: RunnerOptions, choices: number[], length: number): Playthrough {
    const p = new Playthrough(files, opts);
    let k = 0;
    while (p.log.length < length) {
      const ev = p.runner.next();
      p.log.push(ev);
      if (ev.type === 'end' || (ev.type === 'error' && ev.fatal)) break;
      if (ev.type === 'options') {
        if (k >= choices.length) break;
        const c = choices[k++]!;
        if (!ev.options[c]?.available) break;
        p.choose(c);
      }
    }
    return p;
  }

  /** 한 칸 뒤로. 고른 선택지 칸이 마지막이면 고르기 전으로 */
  undo(): Playthrough {
    const l = this.last;
    if (!l) return this;
    const ch = this.choices();
    if (l.type === 'options' && l.chosen !== undefined) {
      return Playthrough.replay(this.files, this.opts, ch.slice(0, -1), this.log.length);
    }
    return Playthrough.replay(this.files, this.opts, ch, this.log.length - 1);
  }
}
