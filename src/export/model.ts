// 내보내기 공통 모델. 파싱한 프로젝트를 "노드마다 읽는 순서대로 늘어선 항목"으로 편다.
// 대사표(xlsx)는 이 중 말하는 줄(대사·선택지·무작위)만 행으로 쓰고, 대본(html·docx)은 전부 그린다.

import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '../project.js';
import type { LineText, Stmt, YarnNode } from '../yarn/ast.js';
import { variablesIn, walk } from '../yarn/parse.js';
import type { ExportOptions } from './types.js';

export type { ExportOptions } from './types.js';

/** 대본에 그리는 항목 하나 */
export type ScriptItem =
  | SpokenItem
  | { kind: 'group'; depth: number; group: 'option' | 'random' }
  | { kind: 'cond'; depth: number; label: string; condition?: string; line: number }
  | { kind: 'command'; depth: number; name: string; args: string; raw: string; line: number }
  | { kind: 'set'; depth: number; text: string; line: number }
  | { kind: 'jump'; depth: number; target: string; detour: boolean; line: number }
  | { kind: 'return'; depth: number; line: number }
  | { kind: 'comment'; depth: number; text: string; line: number };

export interface SpokenItem {
  kind: 'spoken';
  depth: number;
  /** 대사 / 선택지 / 무작위 */
  type: '대사' | '선택지' | '무작위';
  /** 선택지·무작위 묶음 안 차례(1부터) */
  index?: number;
  speaker?: string;
  text: string;
  /** 줄 끝 <<if …>> */
  lineCondition?: string;
  tags: string[];
  line: number;
  /** "(임시 자리)" 처럼 아직 비워 둔 줄 */
  placeholder: boolean;
  /** 줄 끝 // 주석 */
  comment?: string;
}

export interface ScriptNode {
  file: string;
  title: string;
  line: number;
  headers: { key: string; value: string }[];
  items: ScriptItem[];
}

export interface ScriptFile {
  path: string;
  /** 노드 앞(파일 머리) // 주석 */
  comments: string[];
  nodes: ScriptNode[];
}

/** 대사표 한 행 */
export interface TableRow {
  번호: number;
  ID: string;
  파일: string;
  노드: string;
  순서: number;
  종류: '대사' | '선택지' | '무작위';
  화자: string;
  대사: string;
  /** 대사 글자 수(공백 포함, {$변수} 는 쓴 그대로 셈) */
  글자수: number;
  조건: string;
  연출: string;
  다음: string;
  태그: string;
  비고: string;
  줄: number;
  임시: boolean;
}

export interface ExportModel {
  projectName: string;
  root: string;
  date: Date;
  files: ScriptFile[];
  rows: TableRow[];
  characters: { 이름: string; 별칭: string[]; 설명: string; 대사수: number; 파일: string; 카드: boolean }[];
  variables: { 이름: string; 선언: string; 게임변수: boolean; 읽는곳: number; 바꾸는곳: number; 처음: string }[];
  commands: { 이름: string; 등록: boolean | undefined; 횟수: number; 예: string; 처음: string }[];
}

export const DEFAULT_PLACEHOLDER = /\(임시[^)]*\)|\bTODO\b|\bTBD\b|（임시[^）]*）/u;

/** 대사 안 \[ \] \: 같은 막음 표시를 읽는 글자로 되돌린다({…} 표현식은 그대로 둔다). */
export function unescapeText(text: string): string {
  return text.replace(/\\([[\]:])/gu, '$1');
}

export function isPlaceholder(text: string): boolean {
  return DEFAULT_PLACEHOLDER.test(text);
}

/** 줄 하나에서 // 주석을 찾는다(\/ 로 막은 것과 "…" 안은 뺀다). 없으면 undefined */
export function commentOf(line: string): string | undefined {
  let inStr = false;
  for (let k = 0; k < line.length - 1; k++) {
    const ch = line[k];
    if (ch === '\\') { k++; continue; }
    if (ch === '"') inStr = !inStr;
    if (!inStr && ch === '/' && line[k + 1] === '/') return line.slice(k + 2).trim();
  }
  return undefined;
}

function fileHeadComments(source: string): string[] {
  const out: string[] = [];
  for (const raw of source.replace(/^﻿/u, '').split(/\r\n|\r|\n/u)) {
    const t = raw.trim();
    if (!t) continue;
    if (t.startsWith('//')) { out.push(t.slice(2).trim()); continue; }
    break;
  }
  return out;
}

/** 노드 본문을 읽는 순서대로 편다. */
export function flattenNode(node: YarnNode, file: string): ScriptNode {
  // 줄 번호 → 주석. 주석만 있는 줄과 문장 끝 주석을 나눈다.
  const standalone = new Map<number, string>();
  const trailing = new Map<number, string>();
  node.bodyLines.forEach((text, k) => {
    const lineNo = node.bodyStart + k;
    const t = text.trim();
    if (t.startsWith('//')) standalone.set(lineNo, t.slice(2).trim());
    else { const c = commentOf(t); if (c) trailing.set(lineNo, c); }
  });
  const pending = [...standalone.keys()].sort((a, b) => a - b);
  const items: ScriptItem[] = [];
  const flushComments = (before: number, depth: number) => {
    while (pending.length && pending[0]! < before) {
      const ln = pending.shift()!;
      items.push({ kind: 'comment', depth, text: standalone.get(ln)!, line: ln });
    }
  };

  const spoken = (s: LineText & { line: number }, depth: number, type: SpokenItem['type'], index?: number): SpokenItem => ({
    kind: 'spoken', depth, type, index,
    speaker: s.speaker, text: unescapeText(s.text), lineCondition: s.condition, tags: s.tags, line: s.line,
    placeholder: isPlaceholder(s.text), comment: trailing.get(s.line),
  });

  const visit = (stmts: Stmt[], depth: number) => {
    let groupIndex = 0;
    let groupKind: 'option' | 'random' | undefined;
    for (const s of stmts) {
      flushComments(s.line, depth);
      if (s.kind !== 'option' && s.kind !== 'lineGroup') groupKind = undefined;
      switch (s.kind) {
        case 'line':
          items.push(spoken(s, depth, '대사'));
          break;
        case 'option': case 'lineGroup': {
          const g = s.kind === 'option' ? 'option' : 'random';
          if (s.newGroup || groupKind !== g) { items.push({ kind: 'group', depth, group: g }); groupIndex = 0; groupKind = g; }
          groupIndex++;
          items.push(spoken(s, depth, g === 'option' ? '선택지' : '무작위', groupIndex));
          visit(s.body, depth + 1);
          break;
        }
        case 'command':
          items.push({ kind: 'command', depth, name: s.name, args: s.args, raw: s.raw, line: s.line });
          break;
        case 'set':
          items.push({ kind: 'set', depth, text: `${s.variable} ${s.op === 'to' ? '=' : s.op} ${s.expression}`, line: s.line });
          break;
        case 'jump':
          items.push({ kind: 'jump', depth, target: s.target ?? `{${s.expression ?? ''}}`, detour: s.detour, line: s.line });
          break;
        case 'return':
          items.push({ kind: 'return', depth, line: s.line });
          break;
        case 'if':
          s.clauses.forEach((c, k) => {
            flushComments(c.line, depth);
            items.push({ kind: 'cond', depth, line: c.line, condition: c.condition, label: k === 0 ? '조건' : c.condition !== undefined ? '아니고 조건' : '그 밖' });
            visit(c.body, depth + 1);
          });
          break;
        case 'once':
          items.push({ kind: 'cond', depth, line: s.line, condition: s.condition, label: '처음 한 번' });
          visit(s.body, depth + 1);
          if (s.elseBody.length) {
            items.push({ kind: 'cond', depth, line: s.line, label: '두 번째부터' });
            visit(s.elseBody, depth + 1);
          }
          break;
        default: break; // declare·enum 은 변수 표에서 다룬다
      }
    }
  };
  visit(node.body, 0);
  flushComments(Number.MAX_SAFE_INTEGER, 0);
  return { file, title: node.title, line: node.line, headers: node.headers.map((h) => ({ key: h.key, value: h.value })), items };
}

/** 고를 파일·노드 */
function selected(opts: ExportOptions, file: string, node: string): boolean {
  if (opts.files?.length && !opts.files.includes(file)) return false;
  if (opts.nodes?.length && !opts.nodes.includes(node)) return false;
  return true;
}

export function buildModel(project: Project, opts: ExportOptions = {}, sources?: Record<string, string>): ExportModel {
  const includeComments = opts.includeComments ?? false;
  const includePlaceholders = opts.includePlaceholders ?? true;

  const files: ScriptFile[] = [];
  for (const f of project.files) {
    const nodes = f.nodes.filter((n) => selected(opts, f.path, n.title)).map((n) => flattenNode(n, f.path));
    if (!nodes.length) continue;
    for (const n of nodes) {
      n.items = n.items.filter((it) => {
        if (it.kind === 'comment') return includeComments;
        if (it.kind === 'spoken' && it.placeholder) return includePlaceholders;
        return true;
      });
      if (!includeComments) for (const it of n.items) if (it.kind === 'spoken') delete it.comment;
    }
    let comments: string[] = [];
    if (includeComments) {
      const src = sources?.[f.path] ?? readOr(path.join(project.root, f.path));
      comments = fileHeadComments(src);
    }
    files.push({ path: f.path, comments, nodes });
  }

  const rows = buildRows(files);
  return {
    projectName: project.config.이름,
    root: project.root,
    date: opts.date ? new Date(opts.date) : new Date(),
    files,
    rows,
    characters: buildCharacters(project, rows),
    ...buildVarsAndCommands(project, opts),
  };
}

function readOr(p: string): string {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
export function circled(n: number): string {
  return CIRCLED[n - 1] ?? `(${n})`;
}

/** 대사표 행. 조건은 감싼 블록 조건을 바깥부터 " 그리고 " 로 잇는다. */
export function buildRows(files: ScriptFile[]): TableRow[] {
  const rows: TableRow[] = [];
  for (const f of files) for (const n of f.nodes) {
    let order = 0;
    // depth 별 조건 스택: 깊이 d 의 블록 머리(조건·선택지)가 무엇인지
    const ctx: string[] = [];
    let before: string[] = [];    // 직전 행 이후 나온 명령
    let comments: string[] = [];  // 직전 행 이후 나온 주석
    let last: TableRow | undefined;
    for (const it of n.items) {
      if (it.kind === 'group') continue;
      ctx.length = it.depth; // 더 깊은 블록에서 나왔으면 버린다
      switch (it.kind) {
        case 'cond': {
          const c = it.label === '조건' || it.label === '아니고 조건'
            ? `${it.condition}`
            : it.label === '그 밖' ? '그 밖(위 조건이 모두 아닐 때)'
              : it.condition ? `${it.label}(${it.condition})` : it.label;
          ctx[it.depth] = c;
          break;
        }
        case 'command': before.push(it.raw.replace(/\s*\/\/.*$/u, '')); break;
        case 'set': before.push(`<<set ${it.text}>>`); break;
        case 'comment': comments.push(it.text); break;
        case 'jump': case 'return': {
          const t = it.kind === 'return' ? '돌아감' : `${it.detour ? '다녀오기 ' : ''}→ ${it.target}`;
          if (last) last.다음 = last.다음 ? `${last.다음}\n${t}` : t;
          break;
        }
        case 'spoken': {
          order++;
          const conds = ctx.slice(0, it.depth).filter(Boolean);
          if (it.lineCondition) conds.push(it.lineCondition);
          const lineId = it.tags.find((t) => t.startsWith('line:'));
          const notes: string[] = [];
          if (it.placeholder) notes.push('임시');
          if (it.type === '무작위') notes.push('묶음 중 하나가 무작위로 나옴');
          if (comments.length) notes.push(...comments.map((c) => `// ${c}`));
          if (it.comment) notes.push(`// ${it.comment}`);
          const row: TableRow = {
            번호: rows.length + 1,
            ID: lineId ?? `${n.title}_${String(order).padStart(3, '0')}`,
            파일: f.path,
            노드: n.title,
            순서: order,
            종류: it.type,
            화자: it.type === '선택지' ? (it.speaker ? `${it.speaker} (선택)` : '(선택)') : it.speaker ?? '',
            대사: it.type === '대사' ? it.text : `${circled(it.index ?? 1)} ${it.text}`,
            글자수: [...it.text].length,
            조건: conds.join(' 그리고 '),
            연출: before.join('\n'),
            다음: '',
            태그: it.tags.map((t) => `#${t}`).join(' '),
            비고: notes.join('\n'),
            줄: it.line,
            임시: it.placeholder,
          };
          rows.push(row);
          last = row;
          before = []; comments = [];
          // 선택지 본문은 그 선택지를 골랐을 때만 나온다
          if (it.type !== '대사') {
            ctx[it.depth] = [it.lineCondition, it.type === '선택지' ? `선택: ${it.text}` : `무작위: ${it.text}`].filter(Boolean).join(' 그리고 ');
          }
          break;
        }
      }
    }
    // 마지막 대사 뒤에 남은 명령은 그 행 비고에 "뒤:" 로 붙인다
    if (last && before.length) last.비고 = [last.비고, ...before.map((b) => `뒤: ${b}`)].filter(Boolean).join('\n');
    if (last && comments.length) last.비고 = [last.비고, ...comments.map((c) => `// ${c}`)].filter(Boolean).join('\n');
  }
  return rows;
}

function buildCharacters(project: Project, rows: TableRow[]): ExportModel['characters'] {
  const alias = new Map<string, string>();
  for (const c of project.characters) { alias.set(c.이름, c.이름); for (const a of c.별칭) alias.set(a, c.이름); }
  const count = new Map<string, number>();
  for (const r of rows) {
    if (r.종류 === '선택지') continue;
    const sp = r.화자;
    if (!sp) continue;
    const who = alias.get(sp) ?? sp;
    count.set(who, (count.get(who) ?? 0) + 1);
  }
  const out: ExportModel['characters'] = project.characters.map((c) => ({
    이름: c.이름, 별칭: c.별칭, 설명: c.설명 ?? '', 대사수: count.get(c.이름) ?? 0, 파일: c.file, 카드: true,
  }));
  for (const [who, n] of count) if (!project.characters.some((c) => c.이름 === who)) {
    out.push({ 이름: who, 별칭: [], 설명: '', 대사수: n, 파일: '', 카드: false });
  }
  return out;
}

function buildVarsAndCommands(project: Project, opts: ExportOptions): Pick<ExportModel, 'variables' | 'commands'> {
  const vars = new Map<string, ExportModel['variables'][number]>();
  const cmds = new Map<string, ExportModel['commands'][number]>();
  const gameVars = new Set(project.config.게임변수 ?? []);
  const known = project.config.명령 ? new Set([...project.config.명령, 'wait', 'stop']) : undefined;
  const v = (name: string, where: string) => {
    let e = vars.get(name);
    if (!e) { e = { 이름: name, 선언: '', 게임변수: gameVars.has(name), 읽는곳: 0, 바꾸는곳: 0, 처음: where }; vars.set(name, e); }
    return e;
  };
  for (const f of project.files) for (const n of f.nodes) {
    if (!selected(opts, f.path, n.title)) continue;
    const where = (line: number) => `${f.path}:${line} (${n.title})`;
    const read = (expr: string | undefined, line: number) => { if (expr) for (const x of variablesIn(expr)) v(x, where(line)).읽는곳++; };
    const lt = (s: LineText, line: number) => { s.expressions.forEach((e) => read(e, line)); read(s.condition, line); };
    walk(n.body, (s) => {
      switch (s.kind) {
        case 'line': case 'option': case 'lineGroup': lt(s, s.line); break;
        case 'declare': v(s.variable, where(s.line)).선언 = s.expression + (s.type ? ` (${s.type})` : ''); break;
        case 'set': v(s.variable, where(s.line)).바꾸는곳++; read(s.expression, s.line); break;
        case 'if': for (const c of s.clauses) read(c.condition, c.line); break;
        case 'once': read(s.condition, s.line); break;
        case 'jump': read(s.expression, s.line); break;
        case 'command': {
          let e = cmds.get(s.name);
          if (!e) { e = { 이름: s.name, 등록: known ? known.has(s.name) : undefined, 횟수: 0, 예: s.raw, 처음: where(s.line) }; cmds.set(s.name, e); }
          e.횟수++;
          break;
        }
        default: break;
      }
    });
  }
  for (const g of gameVars) v(g, '').게임변수 = true;
  return {
    variables: [...vars.values()].sort((a, b) => a.이름.localeCompare(b.이름, 'ko')),
    commands: [...cmds.values()].sort((a, b) => a.이름.localeCompare(b.이름, 'ko')),
  };
}

/** 모델 전체에서 말하는 줄 수 */
export function spokenCount(model: ExportModel): number {
  return model.rows.length;
}
