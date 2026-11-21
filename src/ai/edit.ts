// 원고 고치기: 후보 넣기(apply), 판에서 되살리기(revert), 맡기기 뒤 바뀐 곳 계산, 후보 미리 점검.

import fs from 'node:fs';
import path from 'node:path';
import { lineTextIssues } from '../checks.js';
import type { Project } from '../project.js';
import { hashText } from '../summary.js';
import { listVersions, readVersionFile, diffLines } from '../versions.js';
import { Ctx, parseLineText, parseYarn } from '../yarn/parse.js';
import { findCharacter, nodeSpan, splitLines } from './context.js';
import type { TaskResult } from './types.js';

export class EditError extends Error {
  constructor(public status: number, message: string, public detail?: unknown) { super(message); }
}

// ---------------- 줄 모양 ----------------

export interface LineParts {
  /** 줄 앞 공백 */
  indent: string;
  /** "-> " "=> " 같은 선택지·무작위 줄 표시(뒤 공백 포함) */
  marker: string;
  /** 화자·대사 */
  body: string;
  /** 줄 끝 <<if …>> 조건(원문 그대로) */
  cond: string;
  /** 줄 끝 #태그들(원문 그대로, 예: "#line:abc #연출") */
  tags: string;
  /** 줄 끝 // 주석(원문 그대로) */
  comment: string;
}

/** 대사 줄을 들여쓰기 / 표시 / 본문 / 조건 / 태그로 나눈다(parseLineText 와 같은 규칙으로 꼬리를 찾는다) */
export function splitLine(line: string): LineParts {
  const indent = /^[ \t]*/u.exec(line)![0];
  let rest = line.slice(indent.length);
  const mk = /^(->|=>)[ \t]*/u.exec(rest);
  const marker = mk ? mk[0] : '';
  rest = rest.slice(marker.length);
  let k = 0; let tail = -1; let depth = 0;
  while (k < rest.length) {
    const ch = rest[k]!;
    if (ch === '\\') { k += 2; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === '#' || (ch === '<' && rest[k + 1] === '<') || (ch === '/' && rest[k + 1] === '/'))) { tail = k; break; }
    k++;
  }
  if (tail < 0) return { indent, marker, body: rest.trimEnd(), cond: '', tags: '', comment: '' };
  const body = rest.slice(0, tail).trimEnd();
  let t = rest.slice(tail);
  const conds: string[] = []; const tags: string[] = [];
  let comment = '';
  while (t.length) {
    t = t.trimStart();
    if (!t) break;
    if (t.startsWith('//')) { comment = t.trimEnd(); break; }
    if (t.startsWith('<<')) {
      const end = t.indexOf('>>');
      if (end < 0) break;
      conds.push(t.slice(0, end + 2)); t = t.slice(end + 2); continue;
    }
    const m = /^#[^\s#<]+/u.exec(t);
    if (m) { tags.push(m[0]); t = t.slice(m[0].length); continue; }
    // 꼬리 뒤에 대사가 이어지면(대사 안 # 등) 꼬리로 보지 않는다
    return { indent, marker, body: rest.trimEnd(), cond: '', tags: '', comment: '' };
  }
  return { indent, marker, body, cond: conds.join(' '), tags: tags.join(' '), comment };
}

/** AI(또는 사용자)가 준 새 줄에 원래 줄의 들여쓰기·선택지 표시·조건·태그를 옮겨 붙인다 */
export function composeLine(originalLine: string, text: string): string {
  const o = splitLine(originalLine);
  const n = splitLine(text.trim());
  const cond = n.cond || o.cond;
  return [o.indent + (n.marker || o.marker) + n.body, cond, o.tags, o.comment].filter((s, i) => i === 0 || s).join(' ');
}

function eolOf(content: string) { return content.includes('\r\n') ? '\r\n' : '\n'; }

function readUtf8(abs: string): string {
  const raw = fs.readFileSync(abs);
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) throw new EditError(415, 'UTF-8 이 아닌 파일이라 고치지 않습니다.');
  return text;
}

export const EDITABLE = /\.(yarn|md|json)$/u;

/**
 * 후보 넣기. 지금 줄이 original 과 같을 때만 바꾼다(앞뒤 공백 무시).
 * 그 줄 번호에 없으면 파일 안에서 같은 글이 딱 한 줄일 때만 그 줄을 쓴다. 아니면 409.
 */
export function applyLine(abs: string, line: number, original: string, text: string): { content: string; line: number; newLine: string; hash: string } {
  if (!EDITABLE.test(abs)) throw new EditError(403, '.yarn, .md, .json 파일만 고칩니다.');
  if (typeof text !== 'string' || !text.trim()) throw new EditError(400, '넣을 줄이 비었습니다.');
  if (/[\r\n]/u.test(text.trim())) throw new EditError(400, '후보는 한 줄이어야 합니다. 여러 줄 수정은 맡기기를 쓰세요.');
  if (!fs.existsSync(abs)) throw new EditError(404, '파일이 없습니다.');
  const content = readUtf8(abs);
  const bom = content.startsWith('﻿') ? '﻿' : '';
  const eol = eolOf(content);
  const lines = content.slice(bom.length).split(/\r\n|\n/u);
  const want = String(original ?? '').trim();
  let idx = line - 1;
  if ((lines[idx] ?? '').trim() !== want) {
    const hits = lines.flatMap((l, i) => (l.trim() === want ? [i] : []));
    if (hits.length !== 1) {
      throw new EditError(409, '보낼 때와 줄이 달라져서 넣지 않았습니다. 다시 제안을 받아 주세요.', { current: lines[line - 1] ?? '' });
    }
    idx = hits[0]!;
  }
  const newLine = composeLine(lines[idx]!, text);
  lines[idx] = newLine;
  const next = bom + lines.join(eol);
  fs.writeFileSync(abs, next, 'utf8');
  return { content: next, line: idx + 1, newLine, hash: hashText(next) };
}

// ---------------- 되살리기 ----------------

/** 판에서 파일(또는 노드 하나)을 되살린다. 판은 지우지 않는다 */
export function revertFromVersion(project: Project, abs: string, file: string, versionId: string, node?: string): void {
  if (!EDITABLE.test(abs)) throw new EditError(403, '.yarn, .md, .json 파일만 되살립니다.');
  if (!listVersions(project).some((v) => v.id === versionId)) throw new EditError(404, `없는 판입니다: ${versionId}`);
  const old = readVersionFile(project, versionId, file);
  if (old === undefined) throw new EditError(404, `판 ${versionId} 에 ${file} 이 없습니다.`);
  if (!node) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, old, 'utf8');
    return;
  }
  if (!file.endsWith('.yarn')) throw new EditError(400, '노드 되살리기는 .yarn 파일만 됩니다.');
  const oldLines = splitLines(old);
  const on = parseYarn(old, file).nodes.find((n) => n.title === node);
  if (!on) throw new EditError(404, `판 ${versionId} 의 ${file} 에 노드 ${node} 가 없습니다.`);
  const os = nodeSpan(on);
  const block = oldLines.slice(os.from - 1, os.to);
  const now = fs.existsSync(abs) ? readUtf8(abs) : '';
  const bom = now.startsWith('﻿') ? '﻿' : '';
  const eol = now ? eolOf(now) : eolOf(old);
  const lines = now ? now.slice(bom.length).split(/\r\n|\n/u) : [];
  const cn = now ? parseYarn(now, file).nodes.find((n) => n.title === node) : undefined;
  if (cn) {
    const cs = nodeSpan(cn);
    lines.splice(cs.from - 1, cs.to - cs.from + 1, ...block);
  } else {
    // 지금 파일에서 노드가 없어졌으면 끝에 붙인다
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('', ...block, '');
  }
  fs.writeFileSync(abs, bom + lines.join(eol), 'utf8');
}

// ---------------- 맡기기 뒤 비교 ----------------

/** 프로젝트 안 고칠 수 있는 파일 전부의 내용(맡기기 전 기억). .git·node_modules·.story-studio 는 뺀다 */
export function snapshotEditable(root: string, maxBytes = 2 * 1024 * 1024): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (/^(\.git|node_modules|\.story-studio)$/iu.test(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && EDITABLE.test(e.name)) {
        try { if (fs.statSync(p).size <= maxBytes) out.set(path.relative(root, p).split(path.sep).join('/'), fs.readFileSync(p, 'utf8')); } catch { /* 건너뜀 */ }
      }
    }
  };
  walk(root);
  return out;
}

/**
 * 맡기기 전/후를 비교해 바뀐 파일과 '메모와 상관없는 곳'을 찾는다.
 * 메모 줄을 지우거나 바꾼 묶음, 메모 줄 바로 앞뒤에 넣은 묶음은 메모 안으로 본다.
 */
export function computeChanges(before: Map<string, string>, after: Map<string, string>, noteLines: Map<string, Set<number>>, ignore: string[] = []): Pick<TaskResult, 'changedFiles' | 'outsideNotes'> {
  const changedFiles: string[] = [];
  const outsideNotes: TaskResult['outsideNotes'] = [];
  const files = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const f of files) {
    if (ignore.includes(f)) continue;
    const a = before.get(f); const b = after.get(f);
    if (a === b) continue;
    changedFiles.push(f);
    const ops = diffLines(a === undefined ? [] : splitLines(a), b === undefined ? [] : splitLines(b));
    const marks = noteLines.get(f) ?? new Set<number>();
    // 묶음(연속된 add/del)마다 판단
    let i = 0;
    let lastNew = 0;
    while (i < ops.length) {
      const o = ops[i]!;
      if (o.op === 'same') { lastNew = o.newLine!; i++; continue; }
      const start = i;
      while (i < ops.length && ops[i]!.op !== 'same') i++;
      const hunk = ops.slice(start, i);
      const prev = ops[start - 1]; const next = ops[i];
      const touches = hunk.some((h) => h.op === 'del' && marks.has(h.oldLine!))
        || (hunk.every((h) => h.op === 'add') && ((prev && marks.has(prev.oldLine!)) || (next && marks.has(next.oldLine!))));
      if (touches) { for (const h of hunk) if (h.op === 'add') lastNew = h.newLine!; continue; }
      for (const h of hunk) {
        if (h.op === 'add') { lastNew = h.newLine!; outsideNotes.push({ file: f, line: h.newLine!, text: `+ ${h.text}` }); }
        else outsideNotes.push({ file: f, line: lastNew + 1, text: `- ${h.text}` });
      }
    }
  }
  return { changedFiles, outsideNotes };
}

// ---------------- 후보 미리 점검 ----------------

/** 후보 줄을 점검 규칙(인물 금지·금지정규식, 대사 안 # [ //, 문법)으로 미리 돌린다 */
export function candidateWarnings(project: Project, originalLine: string, text: string): string[] {
  const out: string[] = [];
  const t = text.trim();
  if (!t) return ['빈 줄입니다.'];
  if (/[\r\n]/u.test(t)) out.push('여러 줄입니다. 한 줄만 넣습니다.');
  const parts = splitLine(t);
  if (parts.tags) out.push(`줄 끝 태그(${parts.tags})는 넣지 않습니다. 원래 줄의 태그를 앱이 붙입니다.`);
  if (/(?<!\\)\/\//u.test(t)) out.push('// 뒤는 주석으로 읽혀 게임에 보이지 않습니다.');
  const ctx = new Ctx('후보');
  const body = parts.body;
  const lt = parseLineText(body, 1, ctx);
  for (const d of ctx.diagnostics) out.push(d.message);
  const o = splitLine(originalLine);
  const olt = parseLineText(o.body, 1, new Ctx('원래'));
  if (olt.speaker && lt.speaker !== olt.speaker) out.push(`화자가 "${olt.speaker}" 에서 "${lt.speaker ?? '(없음)'}" 로 바뀝니다.`);
  const who = findCharacter(project, lt.speaker);
  for (const d of lineTextIssues(lt, who, undefined)) out.push(d.message);
  const exprs = (s: string) => [...s.matchAll(/\{[^}]*\}/gu)].map((m) => m[0].replace(/\s+/gu, '')).sort().join('|');
  if (exprs(o.body) !== exprs(body)) out.push('중괄호 표현식({$변수} 등)이 원래 줄과 다릅니다.');
  return [...new Set(out)];
}
