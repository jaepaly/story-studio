// 메모마다 AI 에 넘길 맥락을 만든다.
// 파일·노드 제목, 노드 전체(줄 번호, 메모 줄 표시), 화자 인물 카드, 메모 글과 답.
// 메모 줄은 resolveAnchor 로 '지금' 줄을 찾는다. 위치를 잃은 메모는 빼고 이유를 남긴다.

import fs from 'node:fs';
import path from 'node:path';
import { loadProject, type Character, type Project } from '../project.js';
import { ANCHOR_LABEL } from '../notes.js';
import { findNote, NotesError, readNotes, safePath, type NoteView } from '../notesStore.js';
import { walk } from '../yarn/parse.js';
import type { Stmt, YarnNode } from '../yarn/ast.js';

export interface NoteContext {
  note: NoteView;
  file: string;
  /** 지금 줄 번호(1부터) */
  line: number;
  /** 지금 줄 글(앞뒤 공백 제거) */
  original: string;
  /** 노드 제목(.yarn 이 아니면 없음) */
  node?: string;
  speaker?: string;
  character?: Character;
}

/** 노드(또는 md 파일의 둘레) 하나. 같은 노드에 메모가 여럿이면 한 번만 보낸다 */
export interface ContextBlock {
  file: string;
  node?: string;
  /** 줄 번호를 붙인 원문. 메모 줄은 앞에 ▶ 와 메모 id */
  numbered: string;
  noteIds: string[];
}

export interface BuiltContext {
  project: Project;
  items: NoteContext[];
  blocks: ContextBlock[];
  /** 화자 인물 카드(머리글 + 본문 앞부분) */
  cards: { name: string; file: string; text: string }[];
  skipped: { noteId: string; reason: string }[];
}

const CARD_BODY_MAX = 1200;
const MD_AROUND = 15;

function readFileText(root: string, rel: string): string | undefined {
  try {
    const raw = fs.readFileSync(safePath(root, rel));
    const t = raw.toString('utf8');
    return Buffer.from(t, 'utf8').equals(raw) ? t.replace(/^\uFEFF/u, '') : undefined;
  } catch { return undefined; }
}

export function splitLines(content: string): string[] {
  return content.replace(/^\uFEFF/u, '').split(/\r\n|\r|\n/u);
}

/** 노드가 차지하는 줄(머리글 첫 줄 ~ === 줄) */
export function nodeSpan(n: YarnNode): { from: number; to: number } {
  const from = Math.min(n.line, ...n.headers.map((h) => h.line));
  return { from, to: n.endLine > 0 ? n.endLine : n.bodyStart + n.bodyLines.length - 1 };
}

function speakerAt(n: YarnNode, line: number): string | undefined {
  let found: string | undefined;
  walk(n.body, (s: Stmt) => {
    if ((s.kind === 'line' || s.kind === 'option' || s.kind === 'lineGroup') && s.line === line) found = s.speaker;
  });
  return found;
}

export function findCharacter(project: Project, speaker: string | undefined): Character | undefined {
  if (!speaker) return undefined;
  return project.characters.find((c) => c.이름 === speaker) ?? project.characters.find((c) => c.별칭.includes(speaker));
}

function cardText(project: Project, c: Character): string {
  const src = readFileText(project.root, c.file) ?? '';
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(src);
  const head = m ? m[1]!.trim() : '';
  let body = (m ? m[2]! : c.body).trim();
  if (body.length > CARD_BODY_MAX) body = body.slice(0, CARD_BODY_MAX) + '\n…(뒤는 줄임)';
  return `---\n${head}\n---\n${body}`.trim();
}

function numberLines(lines: string[], from: number, to: number, marks: Map<number, string[]>): string {
  const width = String(to).length;
  const out: string[] = [];
  for (let n = from; n <= to; n++) {
    const ids = marks.get(n);
    const mark = ids ? `▶ 메모 ${ids.join(',')} ` : '';
    out.push(`${mark}${String(n).padStart(width)}| ${lines[n - 1] ?? ''}`);
  }
  return out.join('\n');
}

export function buildContext(root: string, noteIds: string[], project: Project = loadProject(root)): BuiltContext {
  const data = readNotes(root, project.config);
  if (data.errors.length) throw new NotesError(422, `${data.path} ${data.errors[0]!.line}번째 줄: ${data.errors[0]!.message}`);
  const items: NoteContext[] = [];
  const skipped: BuiltContext['skipped'] = [];
  const seen = new Set<string>();
  for (const raw of noteIds) {
    let note: NoteView;
    try { note = findNote(data.notes, raw) as NoteView; } catch (e) { skipped.push({ noteId: raw, reason: (e as Error).message }); continue; }
    if (seen.has(note.id)) continue;
    seen.add(note.id);
    const r = note.resolved;
    if (r.missingFile) { skipped.push({ noteId: note.id, reason: `${note.file} 파일이 없습니다.` }); continue; }
    if (r.state === 'lost') { skipped.push({ noteId: note.id, reason: `${ANCHOR_LABEL.lost}: "${note.anchor}" 줄을 ${note.file} 에서 찾지 못했습니다.` }); continue; }
    const yf = project.files.find((f) => f.path === note.file);
    const node = yf?.nodes.find((n) => { const s = nodeSpan(n); return r.line >= s.from && r.line <= s.to; });
    const speaker = node ? speakerAt(node, r.line) : undefined;
    items.push({ note, file: note.file, line: r.line, original: (r.current ?? '').trim(), node: node?.title, speaker, character: findCharacter(project, speaker) });
  }

  // 노드(또는 md 둘레)마다 한 덩어리
  const blocks: ContextBlock[] = [];
  const byKey = new Map<string, NoteContext[]>();
  for (const it of items) {
    const key = it.node ? `${it.file}\u0000${it.node}\u0000${nodeKeyLine(project, it)}` : `${it.file}\u0000\u0000${it.line}`;
    const l = byKey.get(key) ?? [];
    l.push(it);
    byKey.set(key, l);
  }
  for (const list of byKey.values()) {
    const first = list[0]!;
    const content = readFileText(root, first.file) ?? '';
    const lines = splitLines(content);
    const marks = new Map<number, string[]>();
    for (const it of list) marks.set(it.line, [...(marks.get(it.line) ?? []), it.note.id]);
    let from: number; let to: number;
    const yf = project.files.find((f) => f.path === first.file);
    const node = first.node ? yf?.nodes.find((n) => n.title === first.node && nodeKeyLine(project, first) === nodeSpan(n).from) : undefined;
    if (node) ({ from, to } = nodeSpan(node));
    else {
      from = Math.max(1, Math.min(...list.map((x) => x.line)) - MD_AROUND);
      to = Math.min(lines.length, Math.max(...list.map((x) => x.line)) + MD_AROUND);
    }
    blocks.push({ file: first.file, node: first.node, numbered: numberLines(lines, from, to, marks), noteIds: list.map((x) => x.note.id) });
  }

  const cards: BuiltContext['cards'] = [];
  for (const c of new Set(items.map((i) => i.character).filter((c): c is Character => !!c))) {
    cards.push({ name: c.이름, file: c.file, text: cardText(project, c) });
  }
  return { project, items, blocks, cards, skipped };
}

/** 같은 제목 노드(when: 묶음)를 가르려고 노드 첫 줄을 열쇠에 넣는다 */
function nodeKeyLine(project: Project, it: NoteContext): number {
  const yf = project.files.find((f) => f.path === it.file);
  const n = yf?.nodes.find((x) => { const s = nodeSpan(x); return x.title === it.node && it.line >= s.from && it.line <= s.to; });
  return n ? nodeSpan(n).from : 0;
}

/** 프로젝트 기준 상대 경로 → 사람이 읽는 짧은 이름 */
export function shortName(file: string): string {
  return path.posix.basename(file.split('\\').join('/'));
}

