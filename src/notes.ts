// 줄 메모(수정 요청).
// 읽다가 줄마다 고쳐 달라는 말을 남기고, 에이전트가 그것을 읽어 파일을 고친 뒤 답을 달고 '반영됨'으로 바꾼다.
// 메모는 프로젝트 안 md 파일 하나(기본 메모.md)에 사람도 에이전트도 읽을 수 있는 정해진 모양으로 적는다.
// 이 파일은 화면(web)에서도 가져다 쓰므로 node 전용 모듈을 쓰지 않는다. 파일 읽고 쓰기는 notesStore.ts.

import { parseYarn } from './yarn/parse.js';

export const NOTE_STATUSES = ['열림', '반영됨', '닫힘'] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];
export const NOTE_AUTHORS = ['사용자', '에이전트'] as const;
export type NoteAuthor = (typeof NOTE_AUTHORS)[number];

export interface NoteReply {
  author?: NoteAuthor;
  /** "YYYY-MM-DD HH:mm" (이 PC 시각) */
  at: string;
  text: string;
}

export interface Note {
  id: string;
  /** 프로젝트 기준 상대 경로 */
  file: string;
  /** 노드 제목. md 파일 등 노드가 없으면 비운다 */
  node?: string;
  /** 마지막으로 찾은 줄(1부터). 줄 글로 다시 찾을 때 가까운 쪽을 고르는 데 쓴다 */
  line: number;
  /** 메모를 붙인 줄의 글(앞뒤 공백 제거). 줄이 옮겨 가도 이 글로 다시 찾는다 */
  anchor: string;
  /** 메모 내용(여러 줄 가능) */
  text: string;
  status: NoteStatus;
  createdAt: string;
  author?: NoteAuthor;
  replies: NoteReply[];
}

// ---------------- 시각 ----------------
export function nowStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 짧고 치기 쉬운 id (m + 영숫자 4자). 겹치면 한 자씩 늘린다. */
export function newNoteId(existing: Iterable<string>, rand: () => number = Math.random): string {
  const taken = new Set(existing);
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789'; // 헷갈리는 l·o·0·1 은 뺐다
  for (let len = 4; ; len++) {
    for (let t = 0; t < 20; t++) {
      let id = 'm';
      for (let i = 0; i < len; i++) id += abc[Math.floor(rand() * abc.length)]!;
      if (!taken.has(id)) return id;
    }
  }
}

// ---------------- 파일 모양 ----------------
// # 메모
// (설명 주석)
// ## m7k2q [열림]
// - 파일: dialogue/1장.yarn
// - 노드: 여는_장면
// - 줄: 12
// - 원문: 파이몬: 어서 와.
// - 만든 때: 2026-11-21 10:00
// - 쓴 사람: 사용자
//
// > 메모 내용. 여러 줄이면 줄마다 > 로 시작한다.
//
// - 답 [에이전트 2026-11-21 10:05] 바꾼 내용. 둘째 줄부터는 두 칸 들여 쓴다.

export const NOTES_HEADER = `# 메모

<!--
Story Studio 줄 메모(수정 요청) 파일. 화면이나 \`story-studio 메모\` 명령으로 다루는 것이 안전하다.
손으로 고칠 때는 모양을 지킨다:
  ## <id> [열림|반영됨|닫힘]
  - 파일: <프로젝트 기준 경로>
  - 노드: <노드 제목>          (없으면 이 줄을 뺀다)
  - 줄: <줄 번호>
  - 원문: <메모를 붙일 때의 줄 글>
  - 만든 때: YYYY-MM-DD HH:mm
  - 쓴 사람: 사용자|에이전트   (없으면 이 줄을 뺀다)
  (빈 줄)
  > 메모 내용 (줄마다 > 로 시작)
  (빈 줄)
  - 답 [에이전트 YYYY-MM-DD HH:mm] 답 내용 (이어지는 줄은 두 칸 들여쓰기)
-->
`;

const HEAD_RE = /^## (\S+) \[(열림|반영됨|닫힘)\]\s*$/u;
const FIELD_RE = /^- (파일|노드|줄|원문|만든 때|쓴 사람): ?(.*)$/u;
const REPLY_RE = /^- 답 \[(?:(사용자|에이전트) )?([^\]]*)\] ?(.*)$/u;

export interface NotesParseError { line: number; message: string }

/** 메모 파일 읽기. 모양이 어긋난 곳은 errors 에 줄 번호와 함께 담는다(그런 파일은 덮어쓰지 않는다). */
export function parseNotes(source: string): { notes: Note[]; errors: NotesParseError[] } {
  const lines = source.replace(/^﻿/u, '').split(/\r\n|\r|\n/u);
  const notes: Note[] = [];
  const errors: NotesParseError[] = [];
  let cur: (Partial<Note> & { replies: NoteReply[]; body: string[]; headLine: number }) | undefined;
  let inComment = false;
  let lastReply: NoteReply | undefined;

  const finish = () => {
    if (!cur) return;
    const miss = ['file', 'line', 'anchor', 'createdAt'].filter((k) => cur![k as keyof Note] === undefined);
    if (miss.length) {
      const name: Record<string, string> = { file: '파일', line: '줄', anchor: '원문', createdAt: '만든 때' };
      errors.push({ line: cur.headLine, message: `메모 ${cur.id}: ${miss.map((m) => name[m]).join(', ')} 칸이 없습니다.` });
    } else {
      notes.push({
        id: cur.id!, file: cur.file!, node: cur.node, line: cur.line!, anchor: cur.anchor!,
        text: cur.body.join('\n').trim(), status: cur.status!, createdAt: cur.createdAt!, author: cur.author, replies: cur.replies,
      });
    }
    cur = undefined;
    lastReply = undefined;
  };

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    if (inComment) { if (raw.includes('-->')) inComment = false; return; }
    if (/^\s*<!--/u.test(raw)) { if (!raw.includes('-->')) inComment = true; return; }
    const h = HEAD_RE.exec(raw);
    if (h) {
      finish();
      if (notes.some((n) => n.id === h[1])) errors.push({ line: lineNo, message: `같은 id 의 메모가 또 있습니다: ${h[1]}` });
      cur = { id: h[1]!, status: h[2] as NoteStatus, replies: [], body: [], headLine: lineNo };
      return;
    }
    if (!cur) {
      if (raw.trim() === '' || /^# /u.test(raw)) return;
      if (/^##/u.test(raw)) errors.push({ line: lineNo, message: '메모 머리가 "## <id> [열림|반영됨|닫힘]" 모양이 아닙니다.' });
      else errors.push({ line: lineNo, message: '메모 밖에 글이 있습니다.' });
      return;
    }
    if (lastReply && /^ {2}/u.test(raw)) { lastReply.text += '\n' + raw.slice(2); return; }
    if (raw.trim() === '') { lastReply = undefined; if (cur.body.length) cur.body.push(''); return; }
    if (/^>/u.test(raw)) { cur.body.push(raw.replace(/^> ?/u, '')); return; }
    const r = REPLY_RE.exec(raw);
    if (r) {
      lastReply = { author: r[1] as NoteAuthor | undefined, at: r[2]!.trim(), text: r[3] ?? '' };
      if (!lastReply.author) delete lastReply.author;
      cur.replies.push(lastReply);
      return;
    }
    const f = FIELD_RE.exec(raw);
    if (f) {
      const v = f[2]!;
      switch (f[1]) {
        case '파일': cur.file = v.trim(); break;
        case '노드': if (v.trim()) cur.node = v.trim(); break;
        case '줄': {
          const n = Number(v.trim());
          if (!Number.isInteger(n) || n < 1) errors.push({ line: lineNo, message: `줄 번호가 올바르지 않습니다: ${v}` });
          else cur.line = n;
          break;
        }
        case '원문': cur.anchor = v.trim(); break;
        case '만든 때': cur.createdAt = v.trim(); break;
        case '쓴 사람':
          if ((NOTE_AUTHORS as readonly string[]).includes(v.trim())) cur.author = v.trim() as NoteAuthor;
          else if (v.trim()) errors.push({ line: lineNo, message: `쓴 사람은 사용자 또는 에이전트입니다: ${v}` });
          break;
      }
      return;
    }
    errors.push({ line: lineNo, message: `메모 ${cur.id} 안에서 알 수 없는 줄입니다. 내용은 > 로, 답은 "- 답 [...]" 로 시작합니다.` });
  });
  finish();
  return { notes, errors };
}

export function serializeNote(n: Note): string {
  const out = [`## ${n.id} [${n.status}]`, `- 파일: ${n.file}`];
  if (n.node) out.push(`- 노드: ${n.node}`);
  out.push(`- 줄: ${n.line}`, `- 원문: ${oneLine(n.anchor)}`, `- 만든 때: ${n.createdAt}`);
  if (n.author) out.push(`- 쓴 사람: ${n.author}`);
  out.push('');
  const body = n.text.trim() ? n.text.trim().split(/\r?\n/u) : [''];
  for (const l of body) out.push(l ? `> ${l}` : '>');
  if (n.replies.length) {
    out.push('');
    for (const r of n.replies) {
      const [first, ...more] = r.text.trim().split(/\r?\n/u);
      out.push(`- 답 [${r.author ? r.author + ' ' : ''}${r.at}] ${first ?? ''}`.trimEnd());
      for (const m of more) out.push(m.trim() ? `  ${m}` : '  ');
    }
  }
  return out.join('\n');
}

export function serializeNotes(notes: Note[]): string {
  return NOTES_HEADER + notes.map((n) => '\n' + serializeNote(n) + '\n').join('');
}

/** 메모 하나의 판 표시. 화면이 불러온 뒤 바깥에서 그 메모가 바뀌었는지 볼 때 쓴다. */
export function noteRev(n: Note): string {
  const s = serializeNote(n);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function oneLine(s: string) { return s.replace(/\s*[\r\n]+\s*/gu, ' ').trim(); }

// ---------------- 줄 다시 찾기 ----------------
export type AnchorState = 'ok' | 'moved' | 'changed' | 'lost';

export interface Resolved {
  /** ok: 그 자리 그대로 / moved: 같은 글이 다른 줄에 / changed: 글이 바뀜(가장 비슷한 줄) / lost: 위치 잃음 */
  state: AnchorState;
  /** 지금 줄 번호. lost 면 가장 가까운 줄 */
  line: number;
  /** 지금 그 줄의 글 */
  current?: string;
  /** 파일이 없어짐 */
  missingFile?: boolean;
}

export interface NodeRange { title: string; from: number; to: number }

/** .yarn 이면 노드마다 본문 줄 범위(--- 다음 줄 ~ === 앞 줄) */
export function nodeRanges(content: string, file: string): NodeRange[] {
  if (!file.endsWith('.yarn')) return [];
  return parseYarn(content, file).nodes.map((n) => ({ title: n.title, from: n.bodyStart, to: n.endLine - 1 }));
}

/** 줄 번호 → 그 줄이 든 노드 제목 */
export function nodeAt(ranges: NodeRange[], line: number): string | undefined {
  return ranges.find((r) => line >= r.from && line <= r.to)?.title;
}

function norm(s: string) { return s.replace(/\s+/gu, ' ').trim(); }

function bigrams(s: string): Map<string, number> {
  const t = s.replace(/\s+/gu, '');
  const m = new Map<string, number>();
  if (t.length < 2) { if (t) m.set(t, 1); return m; }
  for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}

/** 두 글이 얼마나 비슷한지 (0~1, 글자 두 개씩 묶어 겹치는 비율) */
export function similarity(a: string, b: string): number {
  if (norm(a) === norm(b)) return 1;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, na = 0, nb = 0;
  for (const v of A.values()) na += v;
  for (const v of B.values()) nb += v;
  for (const [g, v] of A) inter += Math.min(v, B.get(g) ?? 0);
  return na + nb ? (2 * inter) / (na + nb) : 0;
}

const FUZZY_IN_NODE = 0.45;
const FUZZY_IN_FILE = 0.6;

/** 메모가 지금 어느 줄에 붙어 있는지 찾는다. 노드 안에서 같은 글 → 비슷한 글 → 가장 가까운 줄 순. */
export function resolveAnchor(note: Pick<Note, 'node' | 'line' | 'anchor'>, content: string | undefined, ranges: NodeRange[] = []): Resolved {
  if (content === undefined) return { state: 'lost', line: note.line, missingFile: true };
  const lines = content.replace(/^﻿/u, '').split(/\r\n|\r|\n/u);
  const total = Math.max(lines.length, 1);
  const want = norm(note.anchor);
  const textAt = (n: number) => lines[n - 1] ?? '';
  const range = note.node ? ranges.find((r) => r.title === note.node) : undefined;
  const from = range ? range.from : 1;
  const to = range ? Math.max(range.from, range.to) : total;
  const nearest = (cands: number[]) => cands.reduce((a, b) => (Math.abs(b - note.line) < Math.abs(a - note.line) ? b : a));
  const usable = (n: number) => { const t = textAt(n).trim(); return t !== '' && t !== '---' && t !== '==='; };

  const search = (a: number, b: number, threshold: number): Resolved | undefined => {
    const exact: number[] = [];
    for (let n = a; n <= b; n++) if (norm(textAt(n)) === want) exact.push(n);
    if (exact.length) {
      const n = nearest(exact);
      return { state: n === note.line ? 'ok' : 'moved', line: n, current: textAt(n).trim() };
    }
    if (!want) return undefined;
    let best = 0; let bestLines: number[] = [];
    for (let n = a; n <= b; n++) {
      if (!usable(n)) continue;
      const s = similarity(want, textAt(n));
      if (s > best + 1e-9) { best = s; bestLines = [n]; } else if (Math.abs(s - best) <= 1e-9) bestLines.push(n);
    }
    if (best >= threshold && bestLines.length) {
      const n = nearest(bestLines);
      return { state: 'changed', line: n, current: textAt(n).trim() };
    }
    return undefined;
  };

  const found = search(from, to, FUZZY_IN_NODE)
    // 노드가 없어졌으면(이름을 바꿈) 파일 전체에서 같은 글·꽤 비슷한 글을 찾는다.
    // 노드가 있는데 그 안에 없으면 다른 노드의 같은 글은 다른 줄일 가능성이 커서 찾지 않는다.
    ?? (!range && note.node ? search(1, total, FUZZY_IN_FILE) : undefined);
  if (found) return found;
  const n = Math.min(Math.max(note.line, from), to, total);
  return { state: 'lost', line: n, current: textAt(n).trim() || undefined };
}

/** 줄 번호를 지금 위치로 맞춘다(같은 글이나 비슷한 글을 찾은 경우만). 바뀐 메모만 새 객체. */
export function refreshLine(note: Note, r: Resolved): Note {
  if (r.state === 'lost' || r.line === note.line) return note;
  return { ...note, line: r.line };
}

/** 사람이 읽는 상태 이름 */
export const ANCHOR_LABEL: Record<AnchorState, string> = { ok: '그대로', moved: '줄 옮겨 감', changed: '줄 글이 바뀜', lost: '위치 잃음' };
