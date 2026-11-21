// 쓰기 화면 블록 편집기: .yarn 글을 블록(대사·해설·명령·선택지·조건 …)으로 보여 주고, 블록을 고치면 그 줄만 바꾼 글을 buffer 에 넣는다.
// 글 변환은 모두 src/yarn/blockEdit.ts · lineEdit.ts 가 하고, 여기서는 화면·되돌리기 기록·포커스·끌기만 다룬다.
// 고친 글은 '저장 안 됨' 이 되고 Ctrl+S 로 저장한다.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { Diagnostic } from '../../../src/yarn/ast';
import { ID_RE } from '../../../src/yarn/parse';
import {
  buildBlocks, bodySlots, clauseRange, commentLine, declareInner, elseifAt, findByKey, insertAtSlot, insertRawAt, jumpInner, keyAtLine,
  lineTextProblem, makeLine, moveLines, moveTarget, orderKeys, rangeOf, setClauseCondition, setCommentText,
  setDeclareParts, setInner, setJumpTarget, setLineCondition, setLineParts, setSetParts, valueFromDisplay, valueToDisplay,
  type Block, type BlockDoc, type Body, type CommandBlock, type CommentBlock, type DeclareBlock, type IfBlock, type JumpBlock,
  type LineBlock, type NodeBlocks, type OptionItem, type OptionsBlock, type Pending, type RawBlock, type SetBlock, type Slot,
} from '../../../src/yarn/blockEdit';
import {
  changedLines, commandArgsProblem, commandNameProblem, deleteLines, getLine, makeCommand, replaceLine, setCommand, splitLine, splitSpeaker,
} from '../../../src/yarn/lineEdit';
import { appendNode, removeNode, suggestTitle } from '../../../src/yarn/structure';
import { Confirm } from '../ai/AiBar';
import { BUILTIN_COMMANDS, type AssistContext } from '../assist/context';
import { composing } from '../assist/Picker';
import { ReadNoteButton, type ReadNotes } from '../notes/ReadNoteButton';
import { setCursor, usePersistent } from '../prefs';
import {
  asVar, ChevronGlyph, CondFields, GripGlyph, LineInput, normText, PenGlyph, PickButton, SpeakerField, TextField, TrashGlyph, UndoGlyph,
  VAR_NEW, varItems,
} from './fields';
import './blocks.css';

export interface BlockEditorProps {
  path: string;
  /** buffer 글(줄바꿈 \n) */
  source: string;
  saved: string;
  assist: AssistContext;
  diagnostics: Diagnostic[];
  notes?: ReadNotes;
  onChange: (next: string) => void;
  onSave: () => void;
  /** 고른 블록의 줄 범위(오른쪽 원고 강조) */
  onSelect?: (range: { from: number; to: number } | undefined) => void;
  /** 바깥에서 이 줄의 블록 고르기(빠르게 찾기·흐름도·원고 커서). focus 면 그 블록에서 바로 쓰게 */
  target?: { line: number; nonce: number; focus: boolean };
  onRename?: (title: string) => void;
  /** 이 파일에 없는 노드로 가기 */
  onOpenNode?: (title: string) => void;
  onAddNote?: (line: number) => void;
  /** 이 노드로 넘어오는 곳(노드 지우기 경고) */
  incoming?: (title: string) => { from: string; line: number }[];
}

// ---------------- 되돌리기 기록 ----------------

interface Step { before: string; after: string; merge?: string }
/** 파일 경로마다 블록 편집 기록. 화면을 오가도 남는다 */
const histories = new Map<string, { undo: Step[]; redo: Step[] }>();

interface FocusReq { key: string; field?: string; caret?: 'start' | 'end' | 'all' | number }
interface ApplyOpts { merge?: string; focus?: FocusReq; pending?: Pending | null; draft?: null; select?: string; status?: string }
type DraftKind = 'command' | 'jump' | 'set' | 'declare' | 'if' | 'elseif';
interface Draft { id: string; slot: Slot | { at: number; indent: string; replaceBlank?: boolean }; kind: DraftKind; prevSpeaker?: string }

const slotId = (s: { at: number; indent: string }) => `${s.at}|${s.indent.replace(/\t/gu, 'T').length}|${s.indent.includes('\t') ? 't' : 's'}`;
const pendingKey = (p: Pending) => (p.marker ? 'o' : 'b') + p.at;

interface Ed {
  doc: BlockDoc;
  assist: AssistContext;
  byLine: Map<number, Diagnostic[]>;
  notes?: ReadNotes;
  changed: Set<number>;
  selected?: string;
  dragKey?: string;
  dropId?: string;
  menu?: string;
  draft?: Draft;
  folded: Set<string>;
  nodeTitles: Set<string>;
  src: () => string;
  apply: (next: string, o?: ApplyOpts) => void;
  select: (key: string) => void;
  focus: (r: FocusReq) => void;
  newLine: (slot: { at: number; indent: string; replaceBlank?: boolean }, speaker: string | undefined, marker?: string, field?: string) => void;
  cancelPending: (refocus?: Element | null, focusPrevOf?: string) => void;
  isPending: (key: string) => boolean;
  editText: (key: string, line: number, speaker: string | undefined, display: string) => void;
  setPendingSpeaker: (speaker: string | undefined) => void;
  setMenu: (id: string | undefined) => void;
  pickInsert: (slot: { at: number; indent: string; replaceBlank?: boolean; prevSpeaker?: string }, kind: InsertKind) => void;
  setDraft: (d: Draft | undefined) => void;
  remove: (key: string, focusPrev?: boolean) => void;
  move: (key: string, dir: -1 | 1) => void;
  nav: (key: string, dir: -1 | 1) => boolean;
  enterAfter: (key: string) => void;
  startDrag: (e: React.PointerEvent, key: string, label: string) => void;
  toggleFold: (title: string) => void;
  goNode: (title: string) => void;
  createNode: (title: string, focusNew?: boolean) => string | undefined;
  onRename?: (title: string) => void;
  askDeleteNode: (title: string) => void;
  addNote?: (line: number) => void;
  lastSpeaker: (before: number) => string | undefined;
}

const EdCtx = createContext<Ed | null>(null);
const useEd = () => useContext(EdCtx)!;

// ---------------- 넣을 것 ----------------

type InsertKind = 'line' | 'narration' | 'command' | 'options' | 'if' | 'set' | 'jump' | 'random' | 'declare' | 'comment';
const INSERT_ITEMS: { kind: InsertKind; label: string; detail: string; glyph: string; key: string }[] = [
  { kind: 'line', label: '대사', detail: '말하는 사람 + 글', glyph: '“', key: '1' },
  { kind: 'narration', label: '해설', detail: '화자 없는 지문', glyph: '¶', key: '2' },
  { kind: 'command', label: '명령', detail: '연출·게임 명령', glyph: '⟨⟩', key: '3' },
  { kind: 'options', label: '선택지 묶음', detail: '플레이어가 고르는 것', glyph: '▸', key: '4' },
  { kind: 'if', label: '조건 상자', detail: '만약 … 일 때만', glyph: '?', key: '5' },
  { kind: 'set', label: '변수 바꾸기', detail: '값 넣기·더하기', glyph: '=', key: '6' },
  { kind: 'jump', label: '넘어가기', detail: '다른 노드로', glyph: '→', key: '7' },
  { kind: 'random', label: '무작위 묶음', detail: '여럿 중 하나를 아무거나', glyph: '∗', key: '8' },
  { kind: 'declare', label: '변수 선언', detail: '처음 값 정하기', glyph: '$', key: '9' },
  { kind: 'comment', label: '메모(주석)', detail: '게임에 안 나오는 글', glyph: '//', key: '0' },
];

// ---------------- 편집기 ----------------

export function BlockEditor(props: BlockEditorProps) {
  const { path, source, saved, assist, diagnostics, notes } = props;
  const propsRef = useRef(props);
  propsRef.current = props;
  const srcRef = useRef(source);
  const seen = useRef(source);
  if (source !== seen.current) { seen.current = source; srcRef.current = source; }

  const [askDel, setAskDel] = useState<string>();
  const [pending, setPendingState] = useState<Pending>();
  const pendingRef = useRef<Pending | undefined>(undefined);
  const setPending = (p: Pending | undefined) => { pendingRef.current = p; setPendingState(p); };
  const [selected, setSelected] = useState<string>();
  const [menu, setMenu] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [dragKey, setDragKey] = useState<string>();
  const [dropId, setDropIdState] = useState<string>();
  const dropRef = useRef<string | undefined>(undefined);
  const setDropId = (id: string | undefined) => { dropRef.current = id; setDropIdState(id); };
  const [status, setStatus] = useState<{ text: string; id: number }>();
  const [foldMap, setFoldMap] = usePersistent<Record<string, string[]>>('ss.blocks.folded', {});
  const folded = useMemo(() => new Set(foldMap[path] ?? []), [foldMap, path]);
  const [, tick] = useReducer((x: number) => x + 1, 0);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusReq = useRef<FocusReq | undefined>(undefined);
  const applied = useRef(source);

  const doc = useMemo(() => buildBlocks(source, pending), [source, pending]);
  const docRef = useRef(doc);
  docRef.current = doc;

  // 블록·선택지·갈래 key → 줄 범위
  const ranges = useMemo(() => {
    const m = new Map<string, [number, number]>();
    const visit = (b: Body) => {
      for (const blk of b.blocks) {
        m.set(blk.key, [blk.line, blk.last]);
        if (blk.kind === 'options') for (const it of blk.items) { m.set(it.key, [it.line, it.last]); visit(it.body); }
        if (blk.kind === 'if') for (const c of blk.clauses) { m.set(c.key, [blk.line, blk.last]); visit(c.body); }
      }
    };
    for (const n of doc.nodes) { m.set(n.key, [n.line, n.endLine]); visit(n.body); }
    return m;
  }, [doc]);
  // 끌어 놓을 자리
  const slotMap = useMemo(() => {
    const m = new Map<string, Slot>();
    const visit = (b: Body) => {
      for (const s of bodySlots(b)) m.set(slotId(s), s);
      for (const blk of b.blocks) {
        if (blk.kind === 'options') for (const it of blk.items) visit(it.body);
        if (blk.kind === 'if') for (const c of blk.clauses) visit(c.body);
      }
    };
    for (const n of doc.nodes) visit(n.body);
    return m;
  }, [doc]);
  const slotMapRef = useRef(slotMap);
  slotMapRef.current = slotMap;

  const byLine = useMemo(() => {
    const m = new Map<number, Diagnostic[]>();
    for (const d of diagnostics) { const l = m.get(d.line) ?? []; l.push(d); m.set(d.line, l); }
    return m;
  }, [diagnostics]);
  const changed = useMemo(() => changedLines(saved, source), [saved, source]);
  const nodeTitles = useMemo(() => new Set([...assist.nodes, ...doc.nodes.map((n) => n.title)]), [assist.nodes, doc]);

  const hist = useCallback(() => {
    let h = histories.get(path);
    if (!h) { h = { undo: [], redo: [] }; histories.set(path, h); }
    return h;
  }, [path]);

  const say = (text: string) => setStatus({ text, id: Date.now() });
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus((s) => (s?.id === status.id ? undefined : s)), 4000);
    return () => clearTimeout(t);
  }, [status]);

  // 바깥(원고 패널·다른 프로그램)에서 글이 바뀌면 아직 안 넣은 새 블록·열린 칸은 닫는다(줄 번호가 달라졌을 수 있음)
  useEffect(() => {
    if (source !== applied.current) {
      applied.current = source;
      if (pendingRef.current) setPending(undefined);
      setDraft(undefined); setMenu(undefined);
    }
  }, [source]);

  const send = (next: string) => {
    applied.current = next;
    srcRef.current = next;
    seen.current = next;
    propsRef.current.onChange(next);
  };

  const apply = (next: string, o: ApplyOpts = {}) => {
    const before = srcRef.current;
    if (next !== before) {
      const h = hist();
      const top = h.undo[h.undo.length - 1];
      if (o.merge && top && top.merge === o.merge && top.after === before) top.after = next;
      else {
        h.undo.push({ before, after: next, merge: o.merge });
        if (h.undo.length > 400) h.undo.shift();
      }
      h.redo = [];
      send(next);
    }
    if (o.pending !== undefined) setPending(o.pending ?? undefined);
    if (o.draft === null) setDraft(undefined);
    if (o.focus) focusReq.current = o.focus;
    if (o.select) setSelected(o.select);
    if (o.status) say(o.status);
    tick();
  };

  const firstDiff = (a: string, b: string) => {
    const x = a.split('\n'); const y = b.split('\n');
    let k = 0;
    while (k < x.length && k < y.length && x[k] === y[k]) k++;
    return k + 1;
  };

  const history = (dir: 'undo' | 'redo') => {
    if (pendingRef.current) setPending(undefined);
    const h = hist();
    const from = dir === 'undo' ? h.undo : h.redo;
    const top = from[from.length - 1];
    if (!top) { say(dir === 'undo' ? '되돌릴 것이 없습니다.' : '다시 할 것이 없습니다.'); return; }
    const want = dir === 'undo' ? top.after : top.before;
    if (want !== srcRef.current) {
      h.undo = []; h.redo = [];
      say('원고 글을 직접 고친 뒤라 블록 되돌리기 기록을 비웠습니다. 원고 칸에서 Ctrl+Z 를 쓰세요.');
      tick();
      return;
    }
    from.pop();
    (dir === 'undo' ? h.redo : h.undo).push(top);
    const before = srcRef.current;
    const next = dir === 'undo' ? top.before : top.after;
    send(next);
    const key = keyAtLine(buildBlocks(next), Math.min(firstDiff(before, next), next.split('\n').length));
    if (key) { focusReq.current = { key, caret: 'end' }; setSelected(key); }
    say(dir === 'undo' ? '되돌렸습니다.' : '다시 했습니다.');
    tick();
  };

  // ---- 포커스 ----
  const doFocus = (r: FocusReq): boolean => {
    const root = rootRef.current;
    if (!root) return false;
    const el = root.querySelector<HTMLElement>(`[data-bk="${r.key}"]`);
    if (!el) return false;
    const own = [...el.querySelectorAll<HTMLElement>('[data-f]')].filter((f) => f.closest('[data-bk]') === el);
    const t = (r.field ? own.find((f) => f.dataset.f === r.field) : undefined) ?? own.find((f) => f.dataset.f === 'text') ?? own[0]
      ?? el.querySelector<HTMLElement>('[data-f]') ?? el;
    t.focus({ preventScroll: true });
    if (t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement) {
      const n = t.value.length;
      // 화자 칸은 들어가면 통째로 골라 두어 바로 쳐서 찾게 한다
      if (r.caret === 'all' || t.getAttribute('role') === 'combobox') t.select();
      else {
        const c = r.caret === 'start' ? 0 : typeof r.caret === 'number' ? Math.min(r.caret, n) : n;
        try { t.setSelectionRange(c, c); } catch { /* select 등 */ }
      }
    }
    t.scrollIntoView({ block: 'nearest' });
    return true;
  };
  useLayoutEffect(() => {
    const r = focusReq.current;
    if (r && doFocus(r)) focusReq.current = undefined;
  });

  // ---- 고르기 → 오른쪽 원고 강조, 상태 표시줄 ----
  const range = selected ? ranges.get(selected) : undefined;
  useEffect(() => {
    propsRef.current.onSelect?.(range ? { from: range[0], to: range[1] } : undefined);
    setCursor(range ? { line: range[0], col: 1 } : undefined);
  }, [range?.[0], range?.[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setCursor(undefined), []);

  // ---- 바깥에서 고르기 ----
  useEffect(() => {
    const t = props.target;
    if (!t) return;
    const d = docRef.current;
    const node = d.nodes.find((n) => t.line >= n.line && t.line <= n.endLine);
    if (node && folded.has(node.title)) toggleFold(node.title);
    const key = keyAtLine(d, t.line);
    if (!key) return;
    setSelected(key);
    requestAnimationFrame(() => {
      const el = rootRef.current?.querySelector<HTMLElement>(`[data-bk="${key}"]`);
      el?.scrollIntoView({ block: t.focus ? 'center' : 'nearest', behavior: t.focus ? 'auto' : 'smooth' });
      if (t.focus) {
        if (key.startsWith('n')) {
          const n = d.nodes.find((x) => x.key === key);
          const first = n?.body.blocks[0];
          if (first) doFocus({ key: first.key, caret: 'end' }); else rootRef.current?.querySelector<HTMLElement>(`[data-bk="${key}"] .bk-node-title`)?.focus();
        } else doFocus({ key, caret: 'end' });
      }
    });
  }, [props.target?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- 새 블록(아직 글에 없음) ----
  const newLine: Ed['newLine'] = (slot, speaker, marker, field) => {
    setMenu(undefined); setDraft(undefined);
    const p: Pending = { at: slot.at, indent: slot.indent, speaker, ...(marker ? { marker } : {}), ...(slot.replaceBlank ? { replaceBlank: true } : {}) };
    setPending(p);
    focusReq.current = { key: pendingKey(p), field: field ?? 'text', caret: 'end' };
    setSelected(pendingKey(p));
    tick();
  };

  const cancelPending: Ed['cancelPending'] = (refocus, focusPrevOf) => {
    const p = pendingRef.current;
    if (!p) return;
    setPending(undefined);
    const shift = (key: string) => {
      const m = /^([a-z])(\d+)$/u.exec(key);
      if (!m || p.replaceBlank) return key;
      const n = Number(m[2]);
      return n > p.at ? `${m[1]}${n - 1}` : key;
    };
    if (focusPrevOf) {
      const order = orderKeys(docRef.current, folded);
      const i = order.indexOf(focusPrevOf);
      const prev = i > 0 ? order[i - 1] : undefined;
      if (prev) { focusReq.current = { key: shift(prev), caret: 'end' }; setSelected(shift(prev)); }
    } else if (refocus && rootRef.current?.contains(refocus)) {
      const host = refocus.closest<HTMLElement>('[data-bk]');
      if (host?.dataset.bk) focusReq.current = { key: shift(host.dataset.bk), field: (refocus as HTMLElement).dataset?.f };
    }
    tick();
  };

  const editText: Ed['editText'] = (key, line, speaker, display) => {
    const t = normText(display);
    const p = pendingRef.current;
    if (p && pendingKey(p) === key) {
      if (!t || lineTextProblem(t, p.speaker)) return;
      apply(insertAtSlot(srcRef.current, p, [makeLine(p.indent, p.speaker, t, p.marker)]), { merge: `t:${key}`, pending: null });
      return;
    }
    if (!t || lineTextProblem(t, speaker)) return; // 비우면 나갈 때 지운다
    const cur = getLine(srcRef.current, line);
    if (cur === undefined) return;
    apply(replaceLine(srcRef.current, line, setLineParts(cur, speaker, t)), { merge: `t:${key}` });
  };

  const lastSpeaker = (before: number): string | undefined => {
    let found: string | undefined;
    const visit = (b: Body) => {
      for (const blk of b.blocks) {
        if (blk.line >= before) return;
        if (blk.kind === 'line' && blk.speaker && !blk.pending) found = blk.speaker;
        if (blk.kind === 'options') for (const it of blk.items) visit(it.body);
        if (blk.kind === 'if') for (const c of blk.clauses) visit(c.body);
      }
    };
    for (const n of docRef.current.nodes) visit(n.body);
    return found;
  };

  const pickInsert: Ed['pickInsert'] = (slot, kind) => {
    setMenu(undefined);
    const speaker = slot.prevSpeaker ?? lastSpeaker(slot.at) ?? assist.speakers[0]?.name;
    switch (kind) {
      case 'line': newLine(slot, speaker, undefined, speaker ? 'text' : 'who'); return;
      case 'narration': newLine(slot, undefined); return;
      case 'options': newLine(slot, undefined, '-> '); return;
      case 'random': newLine(slot, undefined, '=> '); return;
      case 'comment': {
        const key = `m${slot.at}`;
        apply(insertAtSlot(srcRef.current, slot, [commentLine(slot.indent, '') || `${slot.indent}//`]), { focus: { key, caret: 'end' }, select: key });
        return;
      }
      default:
        setDraft({ id: slotId(slot), slot, kind, prevSpeaker: speaker });
        tick();
    }
  };

  const remove: Ed['remove'] = (key, focusPrev = true) => {
    const f = findByKey(docRef.current, key);
    if (!f) return;
    const [from, to] = rangeOf(f);
    const order = orderKeys(docRef.current, folded);
    const i = order.indexOf(key);
    const prev = i > 0 ? order[i - 1] : order[i + 1];
    let focus: FocusReq | undefined;
    if (focusPrev && prev) {
      const pr = ranges.get(prev);
      // 지운 줄이 앞이면 줄 번호가 당겨진다
      const m = /^([a-z])(\d+)$/u.exec(prev);
      const n = pr && m && pr[0] > to ? `${m[1]}${Number(m[2]) - (to - from + 1)}` : prev;
      focus = { key: n, caret: 'end' };
    }
    const what = f.kind === 'option' ? '선택지를' : f.block.kind === 'if' ? '조건 상자를' : f.block.kind === 'options' ? '선택지 묶음을' : '블록을';
    apply(deleteLines(srcRef.current, from, to), { focus, select: focus?.key, status: `${what} 지웠습니다. Ctrl+Z 로 되돌립니다.` });
  };

  const move: Ed['move'] = (key, dir) => {
    if (pendingRef.current) return;
    const f = findByKey(docRef.current, key);
    if (!f) return;
    let at: number; let indent: string;
    if (f.kind === 'option') {
      const items = f.block.items;
      const k = items.indexOf(f.item);
      const other = items[k + dir];
      if (!other) { say(dir < 0 ? '맨 위 선택지입니다.' : '맨 아래 선택지입니다.'); return; }
      at = dir < 0 ? other.line : other.last + 1; indent = f.item.indent;
    } else {
      const t = moveTarget(f.node.body, key, dir);
      if (!t) { say(dir < 0 ? '노드 맨 위입니다.' : '노드 맨 아래입니다.'); return; }
      at = t.at; indent = t.indent;
    }
    const [from, to] = rangeOf(f);
    const r = moveLines(srcRef.current, from, to, at, indent);
    const nk = keyAtLine(buildBlocks(r.text), r.line) ?? key;
    apply(r.text, { focus: { key: f.kind === 'option' ? `o${r.line}` : nk, caret: 'end' }, select: nk });
  };

  const nav: Ed['nav'] = (key, dir) => {
    const order = orderKeys(docRef.current, folded);
    const i = order.indexOf(key);
    const k = order[i + dir];
    if (i < 0 || !k) return false;
    doFocus({ key: k, caret: dir < 0 ? 'end' : 'start' });
    return true;
  };

  /** Enter: 아래에 같은 종류(대사면 같은 화자) 새 블록 */
  const enterAfter: Ed['enterAfter'] = (key) => {
    const f = findByKey(docRef.current, key);
    if (!f) return;
    if (f.kind === 'option') { newLine({ at: f.item.last + 1, indent: f.item.indent }, undefined, f.block.marker); return; }
    const b = f.block;
    if (b.kind === 'options') { const last = b.items[b.items.length - 1]!; newLine({ at: last.last + 1, indent: b.indent }, undefined, b.marker); return; }
    const speaker = b.kind === 'line' ? b.speaker : lastSpeaker(b.line + 1);
    newLine({ at: b.last + 1, indent: b.indent }, speaker);
  };

  // ---- 끌어서 옮기기 ----
  const drag = useRef<{ key: string; from: number; to: number; x: number; y: number; active: boolean; ghost?: HTMLDivElement; label: string; raf?: number; lastY: number } | null>(null);
  const startDrag: Ed['startDrag'] = (e, key, label) => {
    if (e.button !== 0) return;
    if (pendingRef.current) { cancelPending(); return; }
    const f = findByKey(docRef.current, key);
    if (!f) return;
    e.preventDefault();
    const [from, to] = rangeOf(f);
    drag.current = { key, from, to, x: e.clientX, y: e.clientY, active: false, label, lastY: e.clientY };
    const root = rootRef.current!;
    const scroller = root;
    const pickSlot = (cx: number, cy: number) => {
      const self = root.querySelector(`[data-bk="${key}"]`);
      const box = self?.closest('.bk-box') && self?.classList.contains('bk-head') ? self.closest('.bk-box') : self;
      let best: { id: string; d: number } | undefined;
      for (const el of root.querySelectorAll<HTMLElement>('[data-slot]')) {
        if (box && box.contains(el)) continue;
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        let d = Math.abs(cy - (r.top + r.height / 2));
        if (cx < r.left - 6) d += 36 + (r.left - cx) / 4;
        if (!best || d < best.d) best = { id: el.dataset.slot!, d };
      }
      return best?.id;
    };
    const autoscroll = () => {
      const s = drag.current;
      if (!s?.active) return;
      const r = scroller.getBoundingClientRect();
      const edge = 56;
      if (s.lastY < r.top + edge) scroller.scrollTop -= Math.ceil((r.top + edge - s.lastY) / 4);
      else if (s.lastY > r.bottom - edge) scroller.scrollTop += Math.ceil((s.lastY - (r.bottom - edge)) / 4);
      s.raf = requestAnimationFrame(autoscroll);
    };
    const move = (ev: PointerEvent) => {
      const s = drag.current;
      if (!s) return;
      s.lastY = ev.clientY;
      if (!s.active) {
        if (Math.hypot(ev.clientX - s.x, ev.clientY - s.y) < 5) return;
        s.active = true;
        setDragKey(key);
        document.body.classList.add('bk-dragging');
        const g = document.createElement('div');
        g.className = 'bk-ghost';
        g.textContent = s.label;
        document.body.appendChild(g);
        s.ghost = g;
        s.raf = requestAnimationFrame(autoscroll);
      }
      if (s.ghost) { s.ghost.style.left = `${ev.clientX + 14}px`; s.ghost.style.top = `${ev.clientY + 10}px`; }
      const id = pickSlot(ev.clientX, ev.clientY);
      if (id !== dropRef.current) setDropId(id);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', esc, true);
      const s = drag.current;
      drag.current = null;
      document.body.classList.remove('bk-dragging');
      if (s?.raf) cancelAnimationFrame(s.raf);
      s?.ghost?.remove();
      setDragKey(undefined);
      const id = dropRef.current;
      setDropId(undefined);
      if (!s) return;
      if (!s.active) { doFocus({ key }); return; }
      const slot = id ? slotMapRef.current.get(id) : undefined;
      if (!slot) return;
      try {
        const r = moveLines(srcRef.current, s.from, s.to, slot.at, slot.indent);
        if (r.text === srcRef.current) { doFocus({ key }); return; }
        const nk = keyAtLine(buildBlocks(r.text), r.line) ?? key;
        apply(r.text, { focus: { key: nk, caret: 'end' }, select: nk, status: '옮겼습니다. Ctrl+Z 로 되돌립니다.' });
      } catch (err) { say((err as Error).message); }
    };
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); setDropId(undefined); up(); } };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', esc, true);
  };

  // ---- 노드 ----
  const toggleFold = (title: string) => {
    setFoldMap((m) => {
      const cur = new Set(m[path] ?? []);
      if (cur.has(title)) cur.delete(title); else cur.add(title);
      return { ...m, [path]: [...cur] };
    });
  };
  const goNode = (title: string) => {
    const n = docRef.current.nodes.find((x) => x.title === title);
    if (!n) { propsRef.current.onOpenNode?.(title); return; }
    if (folded.has(title)) toggleFold(title);
    setSelected(n.key);
    requestAnimationFrame(() => {
      const el = rootRef.current?.querySelector<HTMLElement>(`[data-bk="${n.key}"]`);
      el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el?.querySelector<HTMLElement>('.bk-node-title')?.focus({ preventScroll: true });
    });
  };
  const createNode: Ed['createNode'] = (name, focusNew = true) => {
    const title = suggestTitle(name);
    if (!title) return '노드 이름을 적으세요.';
    if (!ID_RE.test(title)) return '노드 이름은 글자·숫자·_ 로 씁니다(숫자로 시작하면 앞에 _).';
    if (nodeTitles.has(title)) return `"${title}" 노드가 이미 있습니다.`;
    const r = appendNode(srcRef.current, title);
    if (!focusNew) { apply(r.text, { status: `새 노드 ${title} 를 파일 끝에 만들었습니다.` }); return undefined; }
    const d = buildBlocks(r.text);
    const n = d.nodes.find((x) => x.title === title);
    const s = n && bodySlots(n.body)[0];
    const speaker = lastSpeaker(Number.MAX_SAFE_INTEGER) ?? assist.speakers[0]?.name;
    const p: Pending | null = s ? { at: s.at, indent: s.indent, speaker, ...(s.replaceBlank ? { replaceBlank: true } : {}) } : null;
    apply(r.text, { pending: p, status: `새 노드 ${title} 를 만들었습니다. 첫 줄의 화자를 고르고 Enter 로 대사를 씁니다.` });
    if (p) { focusReq.current = { key: pendingKey(p), field: 'who' }; setSelected(pendingKey(p)); }
    return undefined;
  };

  const ed: Ed = {
    doc, assist, byLine, notes, changed, selected, dragKey, dropId, menu, draft, folded, nodeTitles,
    src: () => srcRef.current, apply,
    select: (key) => { if (key !== selected) setSelected(key); },
    focus: (r) => { if (!doFocus(r)) { focusReq.current = r; tick(); } },
    newLine, cancelPending,
    isPending: (key) => !!pendingRef.current && pendingKey(pendingRef.current) === key,
    editText,
    setPendingSpeaker: (speaker) => { const p = pendingRef.current; if (p) setPending({ ...p, speaker }); },
    setMenu: (id) => { setMenu(id); if (id) setDraft(undefined); },
    pickInsert, setDraft: (d) => { setDraft(d); tick(); }, remove, move, nav, enterAfter, startDrag, toggleFold, goNode, createNode,
    onRename: props.onRename, addNote: props.onAddNote, lastSpeaker, askDeleteNode: (title) => setAskDel(title),
  };

  // ---- 단축키: 되돌리기·저장·메모 ----
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.('.cm-editor')) return;
      const inside = !!t && (rootRef.current?.contains(t) ?? false);
      const free = !t || t === document.body;
      if (!inside && !free) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.altKey && k === 's') {
        e.preventDefault();
        if (pendingRef.current) setPending(undefined);
        setTimeout(() => { const p = propsRef.current; if (p.source !== p.saved) p.onSave(); }, 0);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && (e.code === 'KeyZ' || k === 'z')) { e.preventDefault(); history('undo'); return; }
      if (mod && !e.altKey && ((e.shiftKey && (e.code === 'KeyZ' || k === 'z')) || (!e.shiftKey && (e.code === 'KeyY' || k === 'y')))) { e.preventDefault(); history('redo'); return; }
      if (e.altKey && !mod && e.code === 'KeyM' && inside) {
        e.preventDefault();
        const r = selected ? ranges.get(selected) : undefined;
        if (r && !pendingRef.current) propsRef.current.onAddNote?.(r[0]);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const h = histories.get(path);
  return (
    <EdCtx.Provider value={ed}>
      <div className={`bk-scroll ${dragKey ? 'is-dragging' : ''}`} ref={rootRef} role="region" aria-label="블록 편집기">
        <div className="bk-bar" role="toolbar" aria-label="블록 편집">
          <span className="bk-bar-hint">
            <kbd>Enter</kbd> 다음 줄 · <kbd>/</kbd> 빈 줄에서 블록 고르기 · <kbd>Alt</kbd>+<kbd>↑↓</kbd> 옮기기 · 손잡이 <GripGlyph /> 끌기
          </span>
          {status && <span className="bk-status" role="status">{status.text}</span>}
          <span className="grow" />
          <button type="button" className="bk-mini bk-undo" onClick={() => history('undo')} disabled={!h?.undo.length} title="되돌리기 (Ctrl+Z)"><UndoGlyph />되돌리기</button>
          <button type="button" className="bk-mini bk-undo" onClick={() => history('redo')} disabled={!h?.redo.length} title="다시 하기 (Ctrl+Shift+Z)"><UndoGlyph flip />다시 하기</button>
        </div>
        <div className="bk-page">
          {doc.nodes.map((n, i) => <NodeSection key={n.key} node={n} index={i} />)}
          {doc.nodes.length === 0 && <p className="bk-empty-file">아직 노드가 없습니다. 아래에서 첫 노드를 만들어 보세요.</p>}
          <NewNodeRow />
          {askDel && (() => {
            const n = doc.nodes.find((x) => x.title === askDel);
            const refs = (props.incoming?.(askDel) ?? []).filter((r) => r.from !== askDel);
            return (
              <Confirm title={`${askDel} 노드를 지울까요?`} confirm="지우기" danger onClose={() => setAskDel(undefined)}
                onConfirm={() => {
                  setAskDel(undefined);
                  if (!n) return;
                  apply(removeNode(srcRef.current, n), { status: `노드 ${askDel} 를 지웠습니다. 되돌리려면 Ctrl+Z 또는 위쪽 '되돌리기'.` });
                }}>
                <p>노드 안의 줄 {n ? n.endLine - n.line + 1 : 0}줄이 함께 지워집니다. 저장 전에는 되돌리기로 살릴 수 있고, 저장한 뒤에도 판에서 되살릴 수 있습니다.</p>
                {refs.length > 0 && (
                  <div className="ai-note err">
                    <span>이 노드로 넘어오는 곳이 {refs.length}곳 있습니다({[...new Set(refs.map((r) => r.from))].slice(0, 5).join(', ')}{refs.length > 5 ? ' …' : ''}). 지우면 그 줄은 '없는 노드' 오류가 됩니다.</span>
                  </div>
                )}
              </Confirm>
            );
          })()}
        </div>
      </div>
    </EdCtx.Provider>
  );
}

// ---------------- 노드 ----------------

function NodeSection({ node, index }: { node: NodeBlocks; index: number }) {
  const ed = useEd();
  const open = !ed.folded.has(node.title);
  const ds = ed.byLine.get(node.line);
  const err = countDiags(ed, node.line, node.endLine, 'error');
  const warn = countDiags(ed, node.line, node.endLine, 'warning');
  const lines = countLines(node.body);
  const shown = node.headers.filter((h) => h.key !== 'position');
  return (
    <section className={`bk-node ${open ? '' : 'folded'} ${ed.selected === node.key ? 'sel' : ''}`} data-bk={node.key} aria-label={`노드 ${node.title}`}>
      <header className="bk-node-head">
        <button type="button" className="bk-fold" onClick={() => ed.toggleFold(node.title)} aria-expanded={open} aria-label={`${node.title} ${open ? '접기' : '펴기'}`} title={open ? '접기' : '펴기'}>
          <ChevronGlyph open={open} />
        </button>
        <span className="bk-node-no">{String(index + 1).padStart(2, '0')}</span>
        <button type="button" className="bk-node-title" onClick={() => ed.select(node.key)} onDoubleClick={() => ed.onRename?.(node.title)}
          title="두 번 누르면 이름 바꾸기">{node.title}</button>
        {ed.onRename && (
          <button type="button" className="bk-mini ghost" onClick={() => ed.onRename!(node.title)} title="이 노드 이름 바꾸기(넘어가기 줄까지 함께)" aria-label={`${node.title} 이름 바꾸기`}>
            <PenGlyph />이름
          </button>
        )}
        <button type="button" className="bk-mini ghost bk-del-node" onClick={() => ed.askDeleteNode(node.title)} title="이 노드 지우기(Ctrl+Z 로 되돌림)" aria-label={`${node.title} 노드 지우기`}>
          지우기
        </button>
        {shown.map((h) => <span key={h.key} className="chip">{h.key}: {h.value}</span>)}
        <Mark ds={ds} />
        <span className="grow" />
        {!open && <span className="bk-node-sum">{lines ? `대사·글 ${lines}줄` : '비어 있음'}</span>}
        {err > 0 && <span className="badge error" title="오류">{err}</span>}
        {warn > 0 && <span className="badge warning" title="경고">{warn}</span>}
      </header>
      {open && <>
        <BodyView body={node.body} depth={0} />
        <NodeEnd node={node} />
      </>}
    </section>
  );
}

function countDiags(ed: Ed, from: number, to: number, sev: string) {
  let n = 0;
  for (let l = from; l <= to; l++) n += (ed.byLine.get(l) ?? []).filter((d) => d.severity === sev).length;
  return n;
}
function countLines(b: Body): number {
  let n = 0;
  for (const blk of b.blocks) {
    if (blk.kind === 'line') n++;
    if (blk.kind === 'options') for (const it of blk.items) n += 1 + countLines(it.body);
    if (blk.kind === 'if') for (const c of blk.clauses) n += countLines(c.body);
  }
  return n;
}

/** 노드 끝 '+ 블록 넣기' */
function NodeEnd({ node }: { node: NodeBlocks }) {
  const ed = useEd();
  if (!node.body.blocks.length) return null;
  const slots = bodySlots(node.body);
  const last = slots[slots.length - 1]!;
  const id = slotId(last);
  return (
    <div className="bk-node-end">
      <span className="bk-pop-anchor">
        <button type="button" className="bk-add" onClick={() => ed.setMenu(ed.menu === id ? undefined : id)} aria-haspopup="menu" aria-expanded={ed.menu === id}>
          <span aria-hidden="true">+</span> 블록 넣기
        </button>
      </span>
      <button type="button" className="bk-add subtle" onClick={() => ed.pickInsert(last, 'line')} title="이 노드 끝에 대사 한 줄">
        <span aria-hidden="true">“</span> 대사
      </button>
    </div>
  );
}

function NewNodeRow() {
  const ed = useEd();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState('');
  const [err, setErr] = useState<string>();
  const go = () => { const e = ed.createNode(v); if (e) setErr(e); else { setOpen(false); setV(''); setErr(undefined); } };
  if (!open) {
    return (
      <div className="bk-newnode">
        <button type="button" className="bk-add big" onClick={() => setOpen(true)}><span aria-hidden="true">+</span> 새 노드</button>
        <span className="bk-newnode-hint">파일 끝에 새 장면(노드)을 만듭니다</span>
      </div>
    );
  }
  const title = suggestTitle(v);
  return (
    <div className="bk-newnode open">
      <input autoFocus value={v} placeholder="노드 이름 (예: 판72_본밤)" aria-label="새 노드 이름"
        onChange={(e) => { setV(e.target.value); setErr(undefined); }}
        onKeyDown={(e) => { if (composing(e)) return; if (e.key === 'Enter') go(); if (e.key === 'Escape') { setOpen(false); setV(''); } }} />
      <button type="button" className="primary small" onClick={go} disabled={!v.trim()}>만들기<kbd>Enter</kbd></button>
      <button type="button" className="ghost small" onClick={() => { setOpen(false); setV(''); }}>취소</button>
      {(err || (v.trim() && title !== v.trim())) && <span className={err ? 'bk-err' : 'bk-hint'}>{err ?? `"${title}" 로 만듭니다(띄어쓰기·기호는 _).`}</span>}
    </div>
  );
}

// ---------------- 몸통(블록 목록) ----------------

function BodyView({ body, depth }: { body: Body; depth: number }) {
  const slots = bodySlots(body);
  const out: ReactNode[] = [];
  if (!body.blocks.length) {
    out.push(<SlotRow key={'s' + slotId(slots[0]!)} slot={slots[0]!} empty depth={depth} />);
  } else {
    out.push(<SlotRow key={'s' + slotId(slots[0]!)} slot={slots[0]!} depth={depth} />);
    body.blocks.forEach((b, i) => {
      out.push(<BlockView key={b.key} block={b} depth={depth} />);
      out.push(<SlotRow key={'s' + slotId(slots[i + 1]!)} slot={slots[i + 1]!} depth={depth} />);
    });
  }
  return <div className={`bk-list d${Math.min(depth, 2)}`}>{out}</div>;
}

/** 블록 사이: 마우스를 올리면 + , 끌 때는 놓을 자리 표시. 빈 몸통이면 안내 */
function SlotRow({ slot, empty, depth }: { slot: Slot; empty?: boolean; depth: number }) {
  const ed = useEd();
  const id = slotId(slot);
  if (ed.draft?.id === id) return <DraftView draft={ed.draft} />;
  const menu = ed.menu === id;
  const drop = ed.dropId === id;
  if (empty) {
    return (
      <div className={`bk-slot-empty ${drop ? 'drop' : ''}`} data-slot={id}>
        <span className="bk-pop-anchor">
          <button type="button" className="bk-add" onClick={() => ed.setMenu(menu ? undefined : id)} aria-haspopup="menu" aria-expanded={menu}>
            <span aria-hidden="true">+</span> {depth === 0 ? '첫 블록 넣기' : '여기에 넣기'}
          </button>
          {menu && <InsertMenu onPick={(k) => ed.pickInsert(slot, k)} onClose={() => ed.setMenu(undefined)} />}
        </span>
        <button type="button" className="bk-add subtle" onClick={() => ed.pickInsert(slot, 'line')}><span aria-hidden="true">“</span> 대사 쓰기</button>
        {drop && <span className="bk-drop-label">여기에 놓기</span>}
      </div>
    );
  }
  return (
    <div className={`bk-slot ${menu ? 'open' : ''} ${drop ? 'drop' : ''}`} data-slot={id}>
      <button type="button" className="bk-slot-hit" tabIndex={-1} aria-label="여기에 블록 넣기" aria-haspopup="menu" aria-expanded={menu}
        title="여기에 블록 넣기" onClick={(e) => { e.stopPropagation(); ed.setMenu(menu ? undefined : id); }}>
        <span className="bk-slot-line" aria-hidden="true" />
        <span className="bk-slot-plus" aria-hidden="true">+</span>
      </button>
      {menu && <InsertMenu onPick={(k) => ed.pickInsert(slot, k)} onClose={() => ed.setMenu(undefined)} />}
    </div>
  );
}

function InsertMenu({ onPick, onClose }: { onPick: (k: InsertKind) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const h = (e: PointerEvent) => { if (!box.current?.parentElement?.contains(e.target as Node)) onClose(); };
    window.addEventListener('pointerdown', h, true);
    return () => window.removeEventListener('pointerdown', h, true);
  }, [onClose]);
  return (
    <div className="bk-menu" role="menu" aria-label="넣을 블록" ref={box} onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        const items = [...(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
        else { const it = INSERT_ITEMS.find((x) => x.key === e.key); if (it) { e.preventDefault(); onPick(it.kind); } }
      }}>
      {INSERT_ITEMS.map((it) => (
        <button key={it.kind} type="button" role="menuitem" onClick={() => onPick(it.kind)}>
          <span className="bk-menu-glyph" aria-hidden="true">{it.glyph}</span>
          <span className="bk-menu-label">{it.label}</span>
          <span className="bk-menu-detail">{it.detail}</span>
          <kbd aria-hidden="true">{it.key}</kbd>
        </button>
      ))}
    </div>
  );
}

// ---------------- 블록 껍데기 ----------------

function Mark({ ds }: { ds?: Diagnostic[] }) {
  if (!ds?.length) return null;
  const worst = ds.some((d) => d.severity === 'error') ? 'error' : ds.some((d) => d.severity === 'warning') ? 'warning' : 'info';
  return <span className={`bk-mark ${worst}`} title={ds.map((d) => d.message).join('\n')} aria-label={`${worst === 'error' ? '오류' : worst === 'warning' ? '경고' : '참고'}: ${ds.map((d) => d.message).join(' / ')}`} />;
}

function diagsOf(ed: Ed, lines: number[]) {
  return lines.flatMap((l) => ed.byLine.get(l) ?? []);
}

interface ShellProps {
  k: string;
  /** 옮기기·지우기에 쓰는 블록 key(조건 상자 머리는 상자 key). 기본: k */
  act?: string;
  line: number;
  /** 점검 결과·고친 표시를 볼 줄들(기본: line) */
  lines?: number[];
  className?: string;
  who: ReactNode;
  children: ReactNode;
  tools?: ReactNode;
  /** 끌어서 옮기기 손잡이(선택지 줄은 Alt+↑↓ 만) */
  grip?: boolean;
  dragLabel: string;
  /** 지우기 단추 이름 */
  del?: string;
  noteLine?: number;
  pending?: boolean;
  onBlurOut?: (to: Element | null) => void;
  head?: boolean;
}

function Shell({ k, act = k, line, lines = [line], className = '', who, children, tools, grip = true, dragLabel, del, noteLine = line, pending, onBlurOut, head }: ShellProps) {
  const ed = useEd();
  const ds = pending ? [] : diagsOf(ed, lines);
  const sel = ed.selected === k;
  const edited = !pending && lines.some((l) => ed.changed.has(l));
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className={`bk ${className} ${sel ? 'sel' : ''} ${ed.dragKey === k ? 'dragging' : ''} ${pending ? 'pending' : ''} ${head ? 'bk-head' : ''}`}
      data-bk={k} data-line={line}
      onFocusCapture={() => ed.select(k)}
      onBlurCapture={(e) => { const to = e.relatedTarget as Element | null; if (!to || !ref.current?.contains(to)) onBlurOut?.(to); }}
      onMouseDown={(e) => {
        const t = e.target as HTMLElement;
        if (t.closest('input, textarea, select, button, [role="listbox"], .assist-pop, .bk-pop')) return;
        e.preventDefault();
        ed.focus({ key: k });
      }}>
      <span className="bk-gut">
        {grip && !pending && (
          <span className="bk-grip" role="button" tabIndex={-1} aria-label="끌어서 옮기기 (Alt+↑/↓ 로도)" title="끌어서 옮기기 · Alt+↑/↓"
            onPointerDown={(e) => ed.startDrag(e, act, dragLabel)}>
            <GripGlyph />
          </span>
        )}
        <Mark ds={ds} />
        {edited && <span className="bk-edited" title="고침 · 아직 저장 안 함" aria-label="고침, 저장 안 함" />}
      </span>
      <span className="bk-whocol">{who}</span>
      <span className="bk-main">{children}</span>
      <span className="bk-tools">
        {tools}
        {!pending && <ReadNoteButton line={noteLine} notes={ed.notes} />}
        {del && !pending && (
          <button type="button" className="bk-tool del" tabIndex={-1} onClick={() => ed.remove(act)} title={`${del} (Ctrl+Shift+Backspace) · Ctrl+Z 로 되돌림`} aria-label={del}>
            <TrashGlyph />
          </button>
        )}
      </span>
      {sel && ds.length > 0 && (
        <div className="bk-diag" role="note">
          {ds.map((d, i) => <div key={i} className={d.severity}>{d.message}</div>)}
        </div>
      )}
    </div>
  );
}

/** 칸에서 쓰는 공통 단축키. 다루었으면 true */
function commonKeys(ed: Ed, k: string, e: React.KeyboardEvent): boolean {
  if (composing(e)) return false;
  const mod = e.ctrlKey || e.metaKey;
  if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); ed.move(k, e.key === 'ArrowUp' ? -1 : 1); return true; }
  if (mod && e.shiftKey && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); ed.remove(k); return true; }
  return false;
}

/** 한 줄 칸(input)에서: ↑↓ 로 앞뒤 블록, Enter 로 아래에 새 줄 */
function inputKeys(ed: Ed, k: string, e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>, enter = true) {
  if (commonKeys(ed, k, e)) return;
  if (composing(e)) return;
  if (e.key === 'ArrowUp' && !e.altKey && !(e.target instanceof HTMLSelectElement)) { if (ed.nav(k, -1)) e.preventDefault(); }
  else if (e.key === 'ArrowDown' && !e.altKey && !(e.target instanceof HTMLSelectElement)) { if (ed.nav(k, 1)) e.preventDefault(); }
  else if (e.key === 'Enter' && enter && !(e.target instanceof HTMLSelectElement)) { e.preventDefault(); ed.enterAfter(k); }
}

// ---------------- 블록 종류마다 ----------------

function BlockView({ block, depth }: { block: Block; depth: number }) {
  switch (block.kind) {
    case 'line': return <LineRow b={block} />;
    case 'command': return <CommandRow b={block} />;
    case 'set': return <SetRow b={block} />;
    case 'declare': return <DeclareRow b={block} />;
    case 'jump': return <JumpRow b={block} />;
    case 'comment': return <CommentRow b={block} />;
    case 'raw': return <RawRow b={block} />;
    case 'options': return <OptionsBox b={block} depth={depth} />;
    case 'if': return <IfBox b={block} depth={depth} />;
    default: return null;
  }
}

function summary(b: Block): string {
  switch (b.kind) {
    case 'line': return `${b.speaker ? b.speaker + ': ' : ''}${b.text}`.slice(0, 40) || '대사';
    case 'command': return `명령 ${b.name}`;
    case 'set': return `${b.variable} 바꾸기`;
    case 'declare': return `${b.variable} 선언`;
    case 'jump': return `→ ${b.target ?? '…'}`;
    case 'comment': return `// ${b.text}`.slice(0, 40);
    case 'raw': return b.lines[0]?.trim().slice(0, 40) ?? '글';
    case 'options': return b.random ? '무작위 묶음' : `선택지 ${b.items.length}개`;
    case 'if': return `만약 ${b.clauses[0]?.condition ?? ''}`.slice(0, 40);
    default: return '블록';
  }
}

/** 대사·해설 */
function LineRow({ b }: { b: LineBlock }) {
  const ed = useEd();
  const pending = !!b.pending;
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [warn, setWarn] = useState<string>();
  const curLine = () => getLine(ed.src(), b.line) ?? '';
  const setSpeaker = (name: string | undefined) => {
    if (pending) { ed.setPendingSpeaker(name); return; }
    const cur = curLine();
    const sp = splitSpeaker(splitLine(cur).body);
    if (!normText(b.text) && !sp.text) return;
    ed.apply(replaceLine(ed.src(), b.line, setLineParts(cur, name, b.text)), { status: name ? `화자를 ${name}(으)로 바꿨습니다.` : '해설로 바꿨습니다.' });
  };
  const insertVar = (v: string) => {
    const el = textRef.current;
    const name = asVar(v);
    const pos = el ? el.selectionStart : b.text.length;
    if (pending) { ed.editText(b.key, b.line, b.speaker, `{${name}}`); return; }
    const cur = curLine();
    const p = splitLine(cur); const sp = splitSpeaker(p.body);
    const raw = insertRawAt(sp.text, pos, `{${name}}`);
    const body = sp.prefix + raw;
    ed.apply(replaceLine(ed.src(), b.line, p.indent + p.marker + body + (p.tail && !/^\s/u.test(p.tail) ? ' ' + p.tail : p.tail)),
      { focus: { key: b.key, caret: pos + name.length + 2 } });
  };
  const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>, local: string) => {
    if (commonKeys(ed, b.key, e)) return;
    if (composing(e)) return;
    const el = e.currentTarget;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    const atEnd = el.selectionStart === local.length;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (pending && !normText(local)) return;
      const caret = el.selectionStart;
      if (!pending && caret > 0 && caret < local.length && normText(local.slice(caret))) {
        // 글 가운데서 Enter: 둘로 나눈다
        const before = local.slice(0, caret); const after = local.slice(caret);
        let t = replaceLine(ed.src(), b.line, setLineParts(curLine(), b.speaker, before));
        t = insertAtSlot(t, { at: b.line + 1 }, [makeLine(b.indent, b.speaker, after)]);
        ed.apply(t, { focus: { key: `b${b.line + 1}`, caret: 'start' } });
        return;
      }
      ed.enterAfter(b.key);
      return;
    }
    if (e.key === 'Escape' && pending) { e.preventDefault(); ed.cancelPending(null, b.key); return; }
    if (e.key === '/' && pending && !local) { e.preventDefault(); ed.cancelPending(); ed.setMenu(slotId({ at: b.line, indent: b.indent })); return; }
    if (e.key === 'Backspace' && atStart && !local) { e.preventDefault(); if (pending) ed.cancelPending(null, b.key); else ed.remove(b.key); return; }
    if (e.key === 'ArrowUp' && atStart && !e.shiftKey) { if (ed.nav(b.key, -1)) e.preventDefault(); return; }
    if (e.key === 'ArrowDown' && atEnd && !e.shiftKey) { if (ed.nav(b.key, 1)) e.preventDefault(); }
  };
  const who = (
    <SpeakerField value={b.speaker} assist={ed.assist} onPick={setSpeaker} onPicked={() => requestAnimationFrame(() => textRef.current?.focus())}
      onKey={(e) => { if (!commonKeys(ed, b.key, e) && e.key === 'Escape' && pending) { e.preventDefault(); ed.cancelPending(null, b.key); } }} />
  );
  const tags = b.tags.filter((t) => !t.startsWith('line:'));
  return (
    <Shell k={b.key} line={b.line} className={`bk-line ${b.speaker ? '' : 'narration'}`} who={who} dragLabel={summary(b)} del="이 줄 지우기" pending={pending}
      onBlurOut={(to) => {
        if (ed.isPending(b.key)) {
          // 친 글이 남아 있으면 버리지 않고 넣는다(쓴 대사를 소리 없이 잃지 않게)
          const typed = normText(textRef.current?.value ?? '');
          if (typed) ed.editText(b.key, b.line, b.speaker, typed);
          else ed.cancelPending(to);
        }
        else if (!normText(textRef.current?.value ?? b.text)) ed.remove(b.key, false);
      }}
      tools={!pending && (
        <span className="bk-pop-anchor">
          <PickButton value="" empty="{$}" title="대사 안에 변수 값 넣기" label="변수 넣기" items={varItems(ed.assist)} placeholder="$이름으로 찾기" allowNew={VAR_NEW}
            className="bk-tool var" field="var" onPick={insertVar} />
        </span>
      )}>
      <TextField inputRef={textRef} value={b.text} label={b.speaker ? `${b.speaker}의 대사` : '해설'}
        placeholder={pending ? (b.speaker ? `${b.speaker}의 대사 · 빈 줄에서 / 로 다른 블록` : '해설(지문) · / 로 다른 블록') : b.speaker ? '대사' : '해설'}
        onEdit={(v) => {
          const t = normText(v);
          const colon = !b.speaker && /^[^:]+:/u.test(t) && !/^\s*$/u.test(t.split(':')[0]!);
          setWarn(lineTextProblem(t, b.speaker) ?? (colon ? '해설에 : 가 있으면 그 앞이 화자 이름으로 읽힙니다. 화자를 고르거나 : 대신 다른 글자를 쓰세요.' : undefined));
          ed.editText(b.key, b.line, b.speaker, v);
        }}
        onKey={keys} />
      {b.condition && <span className="cond" title="줄 끝 조건(원고 패널에서 고칩니다)">조건 {b.condition}</span>}
      {tags.map((t) => <span key={t} className="chip tag">#{t}</span>)}
      {warn && <span className="bk-warn" role="alert">{warn}</span>}
    </Shell>
  );
}

function CommandRow({ b }: { b: CommandBlock }) {
  const ed = useEd();
  const items = [
    ...ed.assist.commands.filter((c) => !(BUILTIN_COMMANDS as readonly string[]).includes(c)).map((c) => ({ value: c, detail: '게임 명령' })),
    ...usedCommands(ed.doc).filter((c) => !ed.assist.commands.includes(c) && !(BUILTIN_COMMANDS as readonly string[]).includes(c)).map((c) => ({ value: c, detail: '이 파일에서 쓴 명령' })),
    { value: 'wait', detail: '기본 · 몇 초 쉬기' },
    { value: 'stop', detail: '기본 · 대화 끝내기' },
  ];
  const cur = () => getLine(ed.src(), b.line) ?? '';
  const hint = b.name === 'wait' ? '쉴 초. 예: 1.5' : b.name === 'stop' ? '인자 없음' : '인자 (띄어 쓴 글은 "따옴표")';
  return (
    <Shell k={b.key} line={b.line} className="bk-cmd" who={<span className="bk-label">명령</span>} dragLabel={summary(b)} del="이 명령 지우기">
      <PickButton value={b.name} empty="명령 고르기" title="명령 고르기" label="명령 이름" items={items} placeholder="명령 이름으로 찾기" field="name" className="cmd"
        hint={ed.assist.commands.length ? undefined : 'story-studio.json 의 "명령" 에 게임 명령을 적어 두면 여기에 나옵니다.'}
        allowNew={{ label: (v) => `"${v}" 명령 쓰기`, validate: (v) => commandNameProblem(v) }}
        onPick={(v) => { const l = cur(); if (splitCommandOk(l)) ed.apply(replaceLine(ed.src(), b.line, setCommand(l, v, b.args)), { focus: { key: b.key, field: 'args' } }); }} />
      <LineInput value={b.args} field="args" label="명령 인자" placeholder={hint} mono className="grow-in"
        check={(v) => commandArgsProblem(v)}
        onEdit={(v) => { const l = cur(); if (splitCommandOk(l)) ed.apply(replaceLine(ed.src(), b.line, setCommand(l, b.name, v)), { merge: `a:${b.key}` }); }}
        onKey={(e) => inputKeys(ed, b.key, e)} />
    </Shell>
  );
}
function splitCommandOk(l: string) { try { setCommand(l, 'x', ''); return true; } catch { return false; } }
function usedCommands(doc: BlockDoc): string[] {
  const s = new Set<string>();
  const visit = (b: Body) => { for (const blk of b.blocks) { if (blk.kind === 'command') s.add(blk.name); if (blk.kind === 'options') blk.items.forEach((i) => visit(i.body)); if (blk.kind === 'if') blk.clauses.forEach((c) => visit(c.body)); } };
  doc.nodes.forEach((n) => visit(n.body));
  return [...s];
}

const SET_OPS: { op: string; label: string }[] = [
  { op: '=', label: '을(를) 이 값으로' },
  { op: '+=', label: '에 더하기' },
  { op: '-=', label: '에서 빼기' },
];

function SetRow({ b }: { b: SetBlock }) {
  const ed = useEd();
  const asText = /^"/u.test(b.expression.trim());
  const ops = SET_OPS.some((o) => o.op === b.op) ? SET_OPS : [...SET_OPS, { op: b.op, label: b.op }];
  const put = (variable: string, op: string, expr: string, merge?: string) => {
    const l = getLine(ed.src(), b.line);
    if (l === undefined) return;
    ed.apply(replaceLine(ed.src(), b.line, setSetParts(l, variable, op, expr)), merge ? { merge } : {});
  };
  return (
    <Shell k={b.key} line={b.line} className="bk-var" who={<span className="bk-label">값 바꾸기</span>} dragLabel={summary(b)} del="이 줄 지우기">
      <PickButton value={b.variable} empty="변수" title="어떤 변수를 바꿀까요" label="변수" items={varItems(ed.assist)} placeholder="$이름으로 찾기" allowNew={VAR_NEW}
        field="var" className="var" onPick={(v) => put(asVar(v), b.op, b.expression)} />
      <select className="bk-select" value={b.op} aria-label="바꾸는 방법" onChange={(e) => put(b.variable, e.target.value, b.expression)} onKeyDown={(e) => inputKeys(ed, b.key, e)}>
        {ops.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
      </select>
      <LineInput value={asText ? valueToDisplay(b.expression) : b.expression} field="text" label="값" placeholder="값 (예: 1, 패)"
        check={(v) => (!v.trim() && !asText ? '값을 적으세요.' : />>/u.test(v) ? '>> 는 쓸 수 없습니다.' : undefined)}
        onEdit={(v) => put(b.variable, b.op, valueFromDisplay(v, asText), `v:${b.key}`)} onKey={(e) => inputKeys(ed, b.key, e)} />
    </Shell>
  );
}

function DeclareRow({ b }: { b: DeclareBlock }) {
  const ed = useEd();
  const asText = /^"/u.test(b.expression.trim());
  const put = (variable: string, expr: string, merge: string) => {
    const l = getLine(ed.src(), b.line);
    if (l === undefined) return;
    ed.apply(replaceLine(ed.src(), b.line, setDeclareParts(l, variable, expr, b.type)), { merge });
  };
  return (
    <Shell k={b.key} line={b.line} className="bk-var" who={<span className="bk-label">변수 선언</span>} dragLabel={summary(b)} del="이 줄 지우기">
      <LineInput value={b.variable} field="name" label="변수 이름" mono
        check={(v) => (/^\$[\p{L}_][\p{L}\p{N}_]*$/u.test(v.trim()) ? undefined : '$ 로 시작하고 글자·숫자·_ 로 씁니다.')}
        onEdit={(v) => put(v.trim(), b.expression, `n:${b.key}`)} onKey={(e) => inputKeys(ed, b.key, e)} />
      <span className="bk-word">처음 값</span>
      <LineInput value={asText ? valueToDisplay(b.expression) : b.expression} field="text" label="처음 값" placeholder={asText ? '(빈 글)' : '값'}
        check={(v) => (!v.trim() && !asText ? '값을 적으세요.' : />>/u.test(v) ? '>> 는 쓸 수 없습니다.' : undefined)}
        onEdit={(v) => put(b.variable, valueFromDisplay(v, asText), `v:${b.key}`)} onKey={(e) => inputKeys(ed, b.key, e)} />
      {asText && <span className="bk-word muted">글</span>}
    </Shell>
  );
}

function JumpRow({ b }: { b: JumpBlock }) {
  const ed = useEd();
  const missing = !!b.target && !ed.nodeTitles.has(b.target);
  const items = [...ed.nodeTitles].sort((x, y) => x.localeCompare(y)).map((t) => ({ value: t, detail: ed.doc.nodes.some((n) => n.title === t) ? '이 파일' : '다른 파일' }));
  return (
    <Shell k={b.key} line={b.line} className={`bk-jump ${missing ? 'missing' : ''}`} who={<span className="bk-label">{b.detour ? '다녀오기' : '넘어가기'}</span>} dragLabel={summary(b)} del="이 줄 지우기"
      tools={b.target && !missing && <button type="button" className="bk-tool go" tabIndex={-1} onClick={() => ed.goNode(b.target!)} title={`${b.target} 노드로 가기`} aria-label={`${b.target} 노드로 가기`}>가기 →</button>}>
      {b.target
        ? <PickButton value={`→ ${b.target}`} empty="노드" title="어느 노드로 넘어갈까요" label="넘어갈 노드" items={items} placeholder="노드 이름으로 찾기" field="target" className="node"
            allowNew={{ label: (v) => `새 노드 "${suggestTitle(v)}" 만들고 넘어가기`, validate: (v) => (ID_RE.test(suggestTitle(v)) ? undefined : '노드 이름은 글자·숫자·_ 로 씁니다.') }}
            onPick={(v) => {
              const l = getLine(ed.src(), b.line);
              if (l === undefined) return;
              const t = ed.nodeTitles.has(v) ? v : suggestTitle(v);
              let next = replaceLine(ed.src(), b.line, setJumpTarget(l, t));
              if (!ed.nodeTitles.has(t)) next = appendNode(next, t).text;
              ed.apply(next, { focus: { key: b.key, field: 'target' }, status: ed.nodeTitles.has(t) ? undefined : `새 노드 ${t} 를 파일 끝에 만들었습니다.` });
            }} />
        : <code className="bk-code">{`{${b.expression}}`}</code>}
      {missing && <>
        <span className="bk-warn inline">없는 노드</span>
        <button type="button" className="bk-mini" onClick={() => { ed.createNode(b.target!, false); }} title="이 이름으로 파일 끝에 빈 노드를 만듭니다">새로 만들기</button>
      </>}
    </Shell>
  );
}

function CommentRow({ b }: { b: CommentBlock }) {
  const ed = useEd();
  return (
    <Shell k={b.key} line={b.line} className="bk-comment" who={<span className="bk-label">메모</span>} dragLabel={summary(b)} del="이 메모 지우기">
      <LineInput value={b.text} field="text" label="메모(게임에 안 나옴)" placeholder="게임에 나오지 않는 메모" className="grow-in"
        onEdit={(v) => { const l = getLine(ed.src(), b.line); if (l !== undefined) ed.apply(replaceLine(ed.src(), b.line, setCommentText(l, v)), { merge: `m:${b.key}` }); }}
        onKey={(e) => inputKeys(ed, b.key, e)} />
    </Shell>
  );
}

/** 이 편집기가 블록으로 다루지 않는 줄: 원문 그대로, 고치면 그 줄 글을 고친다 */
function RawRow({ b }: { b: RawBlock }) {
  const ed = useEd();
  const lines = b.lines.map((_, i) => b.line + i);
  return (
    <Shell k={b.key} line={b.line} lines={lines} className="bk-raw" who={<span className="bk-label" title="이 줄은 블록으로 나누지 않고 글 그대로 고칩니다">{b.label}</span>} dragLabel={summary(b)} del="이 글 지우기">
      <span className="bk-raw-lines">
        {b.lines.map((l, i) => (
          <LineInput key={i} value={l} field={i === 0 ? 'text' : `l${i}`} label={`원고 ${b.line + i}번 줄`} mono className="grow-in"
            check={(v) => (/^\s*===\s*$/u.test(v) ? '=== 는 노드 끝이라 여기서 쓸 수 없습니다.' : undefined)}
            onEdit={(v) => ed.apply(replaceLine(ed.src(), b.line + i, v), { merge: `r:${b.line + i}` })}
            onKey={(e) => inputKeys(ed, b.key, e, false)} />
        ))}
      </span>
    </Shell>
  );
}

// ---------------- 선택지 묶음 ----------------

function OptionsBox({ b, depth }: { b: OptionsBlock; depth: number }) {
  const ed = useEd();
  const kind = b.random ? '무작위' : '선택지';
  const allPending = b.items.every((i) => i.pending);
  return (
    <div className={`bk-box ${b.random ? 'bk-random' : 'bk-options'} ${ed.dragKey === b.key ? 'dragging' : ''}`}>
      <Shell k={b.key} line={b.line} lines={[]} className="bk-boxhead" head who={<span className="bk-label">{b.random ? '무작위' : '선택지'}</span>}
        dragLabel={summary(b)} del={allPending ? undefined : `${kind} 묶음 지우기`} pending={allPending} noteLine={b.line}>
        <span className="bk-box-hint">{b.random ? '아래 줄 중 하나를 아무거나 보여 줍니다' : `플레이어가 ${b.items.length}개 중 하나를 고릅니다`}</span>
      </Shell>
      {b.items.map((it, i) => <OptionRow key={it.key} it={it} box={b} index={i} depth={depth} />)}
      {!allPending && (
        <div className="bk-box-foot">
          <button type="button" className="bk-add" onClick={() => { const last = b.items[b.items.length - 1]!; ed.newLine({ at: last.last + 1, indent: b.indent }, undefined, b.marker); }}>
            <span aria-hidden="true">+</span> {b.random ? '무작위 줄 하나 더' : '선택지 하나 더'}
          </button>
        </div>
      )}
    </div>
  );
}

function OptionRow({ it, box, index, depth }: { it: OptionItem; box: OptionsBlock; index: number; depth: number }) {
  const ed = useEd();
  const pending = !!it.pending;
  const [condOpen, setCondOpen] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const keys = (e: React.KeyboardEvent<HTMLTextAreaElement>, local: string) => {
    if (commonKeys(ed, it.key, e)) return;
    if (composing(e)) return;
    const el = e.currentTarget;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    if (e.key === 'Enter') { e.preventDefault(); if (!(pending && !normText(local))) ed.enterAfter(it.key); return; }
    if (e.key === 'Escape' && pending) { e.preventDefault(); ed.cancelPending(null, it.key); return; }
    if (e.key === 'Backspace' && atStart && !local) { e.preventDefault(); if (pending) ed.cancelPending(null, it.key); else ed.remove(it.key); return; }
    if (e.key === 'ArrowUp' && atStart) { if (ed.nav(it.key, -1)) e.preventDefault(); return; }
    if (e.key === 'ArrowDown' && el.selectionStart === local.length) { if (ed.nav(it.key, 1)) e.preventDefault(); }
  };
  const setCond = (c: string | undefined) => {
    const l = getLine(ed.src(), it.line);
    if (l !== undefined) ed.apply(replaceLine(ed.src(), it.line, setLineCondition(l, c)), { merge: `oc:${it.key}` });
  };
  return (
    <div className={`bk-opt ${box.random ? 'random' : ''}`}>
      <Shell k={it.key} line={it.line} className="bk-optline" grip={false} pending={pending}
        who={<span className="bk-opt-mark" aria-hidden="true">{box.random ? '∗' : `▸ ${index + 1}`}</span>}
        dragLabel={it.text} del={pending ? undefined : '이 선택지와 안쪽 지우기'}
        onBlurOut={(to) => {
          if (ed.isPending(it.key)) ed.cancelPending(to);
          else if (!normText(textRef.current?.value ?? it.text)) ed.remove(it.key, false);
        }}
        tools={!pending && !box.random && (
          <button type="button" className={`bk-tool ${it.condition || condOpen ? 'on' : ''}`} tabIndex={-1} onClick={() => setCondOpen((o) => !o)}
            title="이 선택지를 조건이 맞을 때만 보이기" aria-expanded={condOpen}>조건</button>
        )}>
        {it.speaker && <span className="bk-opt-who">{it.speaker}:</span>}
        <TextField inputRef={textRef} value={it.text} label={`${box.random ? '무작위 줄' : '선택지'} ${index + 1}`} className="opt"
          placeholder={pending ? (box.random ? '무작위로 나올 줄' : '플레이어가 고를 글') : '선택지 글'}
          onEdit={(v) => ed.editText(it.key, it.line, it.speaker, v)} onKey={keys} />
        {it.condition && !condOpen && <button type="button" className="cond as-btn" onClick={() => setCondOpen(true)} title="눌러서 조건 고치기">조건 {it.condition}</button>}
      </Shell>
      {condOpen && !pending && (
        <div className="bk-optcond">
          <span className="bk-label">이때만 보임</span>
          <CondFields value={it.condition} assist={ed.assist} onCommit={setCond} autoFocus={!it.condition}
            onKey={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); setCondOpen(false); ed.focus({ key: it.key }); } }} />
          {it.condition && <button type="button" className="bk-mini" onClick={() => { setCond(undefined); setCondOpen(false); }}>조건 빼기</button>}
          <button type="button" className="bk-mini ghost" onClick={() => setCondOpen(false)}>닫기</button>
        </div>
      )}
      {!pending && (
        <div className="bk-inner">
          <BodyView body={it.body} depth={depth + 1} />
        </div>
      )}
    </div>
  );
}

// ---------------- 조건 상자 ----------------

function IfBox({ b, depth }: { b: IfBlock; depth: number }) {
  const ed = useEd();
  const hasElse = b.clauses.some((c) => c.keyword === 'else');
  const setCond = (line: number, c: string, key: string) => {
    const l = getLine(ed.src(), line);
    if (l !== undefined) ed.apply(replaceLine(ed.src(), line, setClauseCondition(l, c)), { merge: `cc:${key}` });
  };
  const endLines = b.endLine ? [b.endLine] : [];
  return (
    <div className={`bk-box bk-if ${ed.dragKey === b.key ? 'dragging' : ''} ${ed.selected === b.key ? 'sel' : ''}`} data-bk={b.key}>
      {b.clauses.map((c, k) => {
        const range = clauseRange(b, k);
        return (
          <div key={c.key} className="bk-clause">
            <Shell k={c.key} act={k === 0 ? b.key : c.key} line={c.line} lines={k === 0 ? [c.line, ...endLines] : [c.line]} head className="bk-boxhead"
              grip={k === 0} dragLabel={summary(b)} noteLine={c.line}
              del={k === 0 ? '조건 상자와 안쪽 모두 지우기' : undefined}
              tools={k > 0 && range && (
                <button type="button" className="bk-tool del" tabIndex={-1} title="이 갈래와 안쪽 지우기 · Ctrl+Z 로 되돌림" aria-label="이 갈래 지우기"
                  onClick={() => ed.apply(deleteLines(ed.src(), range[0], range[1]), { status: '갈래를 지웠습니다.', focus: { key: b.clauses[0]!.key } })}><TrashGlyph /></button>
              )}
              who={<span className="bk-label">{c.keyword === 'if' ? '만약' : c.keyword === 'elseif' ? '아니고 만약' : '그 밖에는'}</span>}>
              {c.keyword !== 'else'
                ? <CondFields value={c.condition} assist={ed.assist} onCommit={(v) => setCond(c.line, v, c.key)}
                    onKey={(e) => { if (commonKeys(ed, b.key, e)) return; if (e.key === 'Enter') { e.preventDefault(); const s = bodySlots(c.body)[0]!; if (!c.body.blocks.length) ed.pickInsert({ ...s, prevSpeaker: ed.lastSpeaker(c.line) }, 'line'); else ed.focus({ key: c.body.blocks[0]!.key, caret: 'end' }); } }} />
                : <span className="bk-box-hint">위 조건이 모두 아닐 때</span>}
            </Shell>
            <div className="bk-inner"><BodyView body={c.body} depth={depth + 1} /></div>
          </div>
        );
      })}
      <div className="bk-box-foot">
        {b.endLine !== undefined && <>
          <button type="button" className="bk-add" onClick={() => ed.setDraft({ id: `elseif:${b.key}`, slot: { at: elseifAt(b)!, indent: b.indent }, kind: 'elseif', prevSpeaker: ed.lastSpeaker(b.line) })}>
            <span aria-hidden="true">+</span> 아니고 만약
          </button>
          {!hasElse && (
            <button type="button" className="bk-add" onClick={() => {
              const at = b.endLine!;
              const inner = b.clauses[0]!.body.indent;
              const t = insertAtSlot(ed.src(), { at }, [`${b.indent}<<else>>`]);
              ed.apply(t);
              ed.newLine({ at: at + 1, indent: inner }, ed.lastSpeaker(b.line));
            }}><span aria-hidden="true">+</span> 그 밖에는</button>
          )}
        </>}
        {ed.draft?.id === `elseif:${b.key}` && <DraftView draft={ed.draft} />}
      </div>
    </div>
  );
}

// ---------------- 넣기 전 칸(명령·넘어가기·변수·조건) ----------------

function DraftView({ draft }: { draft: Draft }) {
  const ed = useEd();
  const { slot, kind } = draft;
  const close = () => ed.setDraft(undefined);
  const put = (lines: string[], o: ApplyOpts = {}) => ed.apply(insertAtSlot(ed.src(), slot, lines), { ...o, draft: null });
  const keyAt = `b${slot.at}`;
  const unit = ed.doc.unit;

  if (kind === 'command') {
    const items = [
      ...ed.assist.commands.filter((c) => !(BUILTIN_COMMANDS as readonly string[]).includes(c)).map((c) => ({ value: c, detail: '게임 명령' })),
      ...usedCommands(ed.doc).filter((c) => !ed.assist.commands.includes(c) && !(BUILTIN_COMMANDS as readonly string[]).includes(c)).map((c) => ({ value: c, detail: '이 파일에서 쓴 명령' })),
      { value: 'wait', detail: '기본 · 몇 초 쉬기' }, { value: 'stop', detail: '기본 · 대화 끝내기' },
    ];
    return (
      <DraftShell label="명령" onCancel={close}>
        <PickButton value="" empty="명령 고르기" title="명령 고르기" label="명령 이름" items={items} placeholder="명령 이름으로 찾기" openNow className="cmd"
          hint={ed.assist.commands.length ? undefined : 'story-studio.json 의 "명령" 에 게임 명령을 적어 두면 여기에 나옵니다.'}
          allowNew={{ label: (v) => `"${v}" 명령 쓰기`, validate: (v) => commandNameProblem(v) }}
          onPick={(v) => put([makeCommand(slot.indent, v, '')], { focus: { key: keyAt, field: 'args' }, select: keyAt })} onClose={close} />
      </DraftShell>
    );
  }
  if (kind === 'jump') {
    const items = [...ed.nodeTitles].sort((x, y) => x.localeCompare(y)).map((t) => ({ value: t, detail: ed.doc.nodes.some((n) => n.title === t) ? '이 파일' : '다른 파일' }));
    return (
      <DraftShell label="넘어가기" onCancel={close}>
        <PickButton value="" empty="노드 고르기" title="어느 노드로 넘어갈까요" label="넘어갈 노드" items={items} placeholder="노드 이름으로 찾기" openNow className="node"
          allowNew={{ label: (v) => `새 노드 "${suggestTitle(v)}" 만들고 넘어가기`, validate: (v) => (ID_RE.test(suggestTitle(v)) ? undefined : '노드 이름은 글자·숫자·_ 로 씁니다.') }}
          onPick={(v) => {
            const t = ed.nodeTitles.has(v) ? v : suggestTitle(v);
            let next = insertAtSlot(ed.src(), slot, [`${slot.indent}<<${jumpInner(t)}>>`]);
            if (!ed.nodeTitles.has(t)) next = appendNode(next, t).text;
            ed.apply(next, { draft: null, focus: { key: keyAt, field: 'target' }, select: keyAt, status: ed.nodeTitles.has(t) ? undefined : `새 노드 ${t} 를 파일 끝에 만들었습니다.` });
          }} onClose={close} />
      </DraftShell>
    );
  }
  if (kind === 'set' || kind === 'declare') return <VarDraft draft={draft} />;
  // if / elseif
  return <CondDraft draft={draft} unit={unit} />;
}

function DraftShell({ label, children, onCancel, onSubmit, submitLabel = '넣기', disabled, error }: {
  label: string; children: ReactNode; onCancel: () => void; onSubmit?: () => void; submitLabel?: string; disabled?: boolean; error?: string;
}) {
  return (
    <div className="bk-draft" role="group" aria-label={`새 ${label}`}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onCancel(); } }}>
      <span className="bk-gut" />
      <span className="bk-whocol"><span className="bk-label">{label}</span></span>
      <span className="bk-main">
        {children}
        {error && <span className="bk-err">{error}</span>}
      </span>
      <span className="bk-draft-actions">
        <button type="button" className="ghost small" onClick={onCancel}>취소<kbd>Esc</kbd></button>
        {onSubmit && <button type="button" className="primary small" onClick={onSubmit} disabled={disabled}>{submitLabel}<kbd>Enter</kbd></button>}
      </span>
    </div>
  );
}

function VarDraft({ draft }: { draft: Draft }) {
  const ed = useEd();
  const { slot, kind } = draft;
  const [variable, setVariable] = useState('');
  const [op, setOp] = useState('=');
  const [value, setValue] = useState('');
  const [err, setErr] = useState<string>();
  const valRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (kind === 'declare') nameRef.current?.focus(); }, [kind]);
  const submit = () => {
    const v = kind === 'declare' ? asVar(variable) : variable;
    if (!v || !/^\$[\p{L}_][\p{L}\p{N}_]*$/u.test(v)) { setErr('변수 이름을 고르거나 적으세요.'); return; }
    if (!value.trim()) { setErr('값을 적으세요. 글이면 그대로, 숫자면 숫자로 적습니다.'); valRef.current?.focus(); return; }
    if (/>>/u.test(value)) { setErr('>> 는 쓸 수 없습니다.'); return; }
    const inner = kind === 'set' ? setInner(v, op, valueFromDisplay(value)) : declareInner(v, valueFromDisplay(value));
    const key = `b${slot.at}`;
    ed.apply(insertAtSlot(ed.src(), slot, [`${slot.indent}<<${inner}>>`]), { draft: null, focus: { key, caret: 'end' }, select: key });
  };
  const keys = (e: React.KeyboardEvent) => { if (composing(e)) return; if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  return (
    <DraftShell label={kind === 'set' ? '값 바꾸기' : '변수 선언'} onCancel={() => ed.setDraft(undefined)} onSubmit={submit} error={err}>
      {kind === 'set'
        ? <PickButton value={variable} empty="변수 고르기" title="어떤 변수를 바꿀까요" label="변수" items={varItems(ed.assist)} placeholder="$이름으로 찾기" allowNew={VAR_NEW} openNow className="var"
            onPick={(v) => { setVariable(asVar(v)); setErr(undefined); requestAnimationFrame(() => valRef.current?.focus()); }} />
        : <input ref={nameRef} className="bk-li-input mono" value={variable} placeholder="$이름" aria-label="새 변수 이름" size={12}
            onChange={(e) => { setVariable(e.target.value); setErr(undefined); }} onKeyDown={keys} />}
      {kind === 'set'
        ? <select className="bk-select" value={op} aria-label="바꾸는 방법" onChange={(e) => setOp(e.target.value)}>{SET_OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}</select>
        : <span className="bk-word">처음 값</span>}
      <input ref={valRef} className="bk-li-input" value={value} placeholder="값 (예: 1, 패, true)" aria-label="값" size={14}
        onChange={(e) => { setValue(e.target.value); setErr(undefined); }} onKeyDown={keys} />
    </DraftShell>
  );
}

function CondDraft({ draft, unit }: { draft: Draft; unit: string }) {
  const ed = useEd();
  const { slot, kind } = draft;
  const [cond, setCond] = useState<string>();
  const [err, setErr] = useState<string>();
  const submit = () => {
    if (!cond) { setErr('변수와 값을 고르세요. 복잡한 조건은 \'글로\' 를 누릅니다.'); return; }
    const src = ed.src();
    if (kind === 'if') {
      const t = insertAtSlot(src, slot, [`${slot.indent}<<if ${cond}>>`, `${slot.indent}<<endif>>`]);
      ed.apply(t, { draft: null });
      ed.newLine({ at: slot.at + 1, indent: slot.indent + unit }, draft.prevSpeaker);
    } else {
      // 아니고 만약: 이웃 갈래의 안쪽 들여쓰기를 따른다
      const t = insertAtSlot(src, slot, [`${slot.indent}<<elseif ${cond}>>`]);
      const iff = findIfAt(ed.doc, slot.at);
      ed.apply(t, { draft: null });
      ed.newLine({ at: slot.at + 1, indent: iff?.clauses[0]?.body.indent ?? slot.indent + unit }, draft.prevSpeaker);
    }
  };
  return (
    <DraftShell label={kind === 'if' ? '만약' : '아니고 만약'} onCancel={() => ed.setDraft(undefined)} onSubmit={submit} error={err}>
      <CondFields value={undefined} assist={ed.assist} autoFocus onCommit={(c) => { setCond(c); setErr(undefined); }}
        onKey={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }} />
    </DraftShell>
  );
}

function findIfAt(doc: BlockDoc, at: number): IfBlock | undefined {
  let found: IfBlock | undefined;
  const visit = (b: Body) => {
    for (const blk of b.blocks) {
      if (blk.kind === 'if') { if (at > blk.line && at <= blk.last) found = blk; blk.clauses.forEach((c) => visit(c.body)); }
      if (blk.kind === 'options') blk.items.forEach((i) => visit(i.body));
    }
  };
  doc.nodes.forEach((n) => visit(n.body));
  return found;
}
