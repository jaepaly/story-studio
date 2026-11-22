// 줄 ID(#line:) 붙이기. 대사표를 남에게 넘길 때 행마다 바뀌지 않는 주소가 있어야
// 검수 의견·번역·녹음이 같은 줄을 가리킨다(Yarn Spinner 표준 태그, Unity 번역 기능도 같은 ID 를 쓴다).
// 이미 #line: 이 있는 줄은 그대로 두고, 없는 대사·선택지 줄에만 붙인다. 다른 줄과 줄 안 다른 글자는 건드리지 않는다.

import fs from 'node:fs';
import { parseYarn } from '../yarn/parse.js';
import type { Stmt } from '../yarn/ast.js';
import { splitLine } from '../yarn/lineEdit.js';

const ID_TAG = /#line:([^\s#]+)/u;

/** 이 글에 이미 있는 줄 ID 들 */
export function lineIdsIn(text: string): string[] {
  const out: string[] = [];
  for (const l of text.split(/\r\n|\n|\r/u)) {
    const m = ID_TAG.exec(l.replace(/\/\/.*$/u, ''));
    if (m) out.push(m[1]!);
  }
  return out;
}

function eachLineStmt(body: Stmt[], f: (line: number, tags: string[]) => void) {
  for (const s of body) {
    if (s.kind === 'line') f(s.line, s.tags);
    else if (s.kind === 'option' || s.kind === 'lineGroup') { f(s.line, s.tags); eachLineStmt(s.body, f); }
    else if (s.kind === 'if') for (const c of s.clauses) eachLineStmt(c.body, f);
    else if (s.kind === 'once') { eachLineStmt(s.body, f); eachLineStmt(s.elseBody, f); }
  }
}

/** 8자리 16진 ID. taken 과 겹치지 않게 */
export function newLineId(taken: Set<string>, rand: () => number = Math.random): string {
  for (;;) {
    let id = '';
    for (let i = 0; i < 8; i++) id += Math.floor(rand() * 16).toString(16);
    if (!taken.has(id)) { taken.add(id); return id; }
  }
}

/**
 * ID 없는 대사·선택지 줄 끝에 ` #line:xxxxxxxx` 를 붙인다. 줄 끝 주석(//)이 있으면 그 앞에.
 * taken 은 프로젝트 전체에서 이미 쓴 ID(새로 만든 것도 여기에 더한다).
 */
export function assignLineIds(text: string, path: string, taken: Set<string>, rand?: () => number): { text: string; added: number } {
  const file = parseYarn(text, path);
  const targets: number[] = [];
  for (const n of file.nodes) eachLineStmt(n.body, (line, tags) => { if (!tags.some((t) => t.startsWith('line:'))) targets.push(line); });
  if (!targets.length) return { text, added: 0 };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r\n|\n/u);
  let added = 0;
  for (const ln of targets) {
    const cur = lines[ln - 1];
    if (cur === undefined || ID_TAG.test(cur)) continue;
    const p = splitLine(cur);
    if (!p.body.trim()) continue;
    const c = p.tail.indexOf('//');
    const tail = c >= 0 ? p.tail.slice(0, c).trimEnd() : p.tail.trimEnd();
    const comment = c >= 0 ? ' ' + p.tail.slice(c) : '';
    lines[ln - 1] = `${p.indent}${p.marker}${p.body}${tail} #line:${newLineId(taken, rand)}${comment}`;
    added++;
  }
  return { text: lines.join(eol), added };
}

/**
 * 프로젝트 원고 파일(files 가 있으면 그 파일만)에 줄 ID 를 붙여 디스크에 쓴다. 붙인 수를 돌려준다.
 * ID 가 겹치지 않게 프로젝트 전체 대사 파일의 ID 를 먼저 모은다. abs: 상대 경로 → 절대 경로(경로 검사 포함)
 */
export function assignProjectLineIds(allFiles: string[], scope: string[] | undefined, abs: (rel: string) => string): number {
  const read = (rel: string) => fs.readFileSync(abs(rel), 'utf8');
  const taken = new Set(allFiles.flatMap((p) => lineIdsIn(read(p))));
  let added = 0;
  for (const rel of scope?.length ? allFiles.filter((p) => scope.includes(p)) : allFiles) {
    const r = assignLineIds(read(rel), rel, taken);
    if (r.added) { fs.writeFileSync(abs(rel), r.text, 'utf8'); added += r.added; }
  }
  return added;
}
