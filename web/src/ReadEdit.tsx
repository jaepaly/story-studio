// 읽기 화면에서 바로 고치기: 줄 고치는 칸, 줄 사이 + 넣기, 지우기, 되돌리기.
// 글 변환은 모두 src/yarn/lineEdit.ts 가 하고, 여기서는 화면과 기록(buffer 단위)만 다룬다.
// 고친 글은 디스크가 아니라 buffer 에 들어가 '저장 안 됨' 이 되고, Ctrl+S 로 저장한다.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { YarnFile } from '../../src/yarn/ast';
import { walk } from '../../src/yarn/parse';
import {
  changedLines, commandArgsProblem, commandNameProblem, conditionProblem, deleteLines, escapeTraps, ifTemplate, indentUnit,
  insertLines, lineList, lineTraps, makeCommand, makeDialogue, narrationLooksLikeSpeaker, optionsTemplate, replaceLine, setCommand,
  setDialogue, speakerProblem, splitCommandLine, splitLine, splitSpeaker, type InsertKind,
} from '../../src/yarn/lineEdit';
import { BUILTIN_COMMANDS, type AssistContext } from './assist/context';
import { composing, Picker } from './assist/Picker';
import './assist/assist.css';
import { speakerColor } from './util';

export interface ReadEditProps {
  /** buffer 글(줄바꿈 \n) */
  source: string;
  /** 마지막으로 저장한 글 */
  saved: string;
  assist: AssistContext;
  onChange: (next: string) => void;
  onSave: () => void;
}

/** 줄 사이 넣는 자리 */
export interface Slot {
  /** 이 줄 앞에 넣는다(1부터) */
  at: number;
  indent: string;
  /** 앞 대사의 화자(새 대사의 처음 화자) */
  prevSpeaker?: string;
  /** 선택지 하나 더(-> / =>) */
  marker?: string;
}
export const slotKey = (s: Slot) => `${s.at}|${s.indent}|${s.marker ?? ''}`;

type DraftKind = 'line' | 'narration' | 'command' | 'if' | 'option';
export interface Draft { slot: Slot; kind: DraftKind }
export interface Editing { line: number; selectAll?: boolean }

export interface EditApi {
  /** 지금 buffer 글(BOM·줄바꿈 그대로) */
  source: () => string;
  lines: string[];
  unit: string;
  changed: Set<number>;
  /** 한 줄에 문장이 둘 이상이라 여기서 고치지 않는 줄 */
  shared: Set<number>;
  editing?: Editing;
  draft?: Draft;
  assist: AssistContext;
  /** 이 줄을 여기서 고칠 수 있는지 */
  canEdit: (line: number, kind: 'line' | 'command') => boolean;
  openLine: (line: number) => void;
  openSlot: (slot: Slot, kind: InsertKind | 'option') => void;
  close: () => void;
  /** 새 글로 바꾸고 기록에 남긴다 */
  apply: (next: string, after?: { open?: Editing; draft?: Draft; status?: string }) => void;
  /** 지금 열린 칸이 쓸 수 있는 글이면 반영하고 true */
  register: (flush: (() => boolean) | undefined) => void;
}

// ---------------- 기록(되돌리기) ----------------

interface Step { before: string; after: string }
/** 파일 경로마다 읽기 화면 편집 기록. 화면을 오가도 남는다 */
const histories = new Map<string, { undo: Step[]; redo: Step[] }>();

export function useReadEdit(path: string, file: YarnFile, props: ReadEditProps | undefined, on: boolean) {
  const source = props?.source ?? '';
  const srcRef = useRef(source);
  srcRef.current = source;
  const propsRef = useRef(props);
  propsRef.current = props;
  const applied = useRef<string | undefined>(undefined);
  const flushRef = useRef<(() => boolean) | undefined>(undefined);
  const [editing, setEditing] = useState<Editing>();
  const [draft, setDraft] = useState<Draft>();
  const [status, setStatus] = useState<{ text: string; undo?: boolean; id: number }>();
  const [, bump] = useReducer((x: number) => x + 1, 0);

  const hist = useCallback(() => {
    let h = histories.get(path);
    if (!h) { h = { undo: [], redo: [] }; histories.set(path, h); }
    return h;
  }, [path]);

  // 바깥(쓰기 화면·다른 프로그램)에서 글이 바뀌었으면 열린 칸을 닫는다(줄 번호가 달라졌을 수 있음)
  useEffect(() => {
    if (source !== applied.current) { setEditing(undefined); setDraft(undefined); flushRef.current = undefined; }
  }, [source]);
  useEffect(() => { setEditing(undefined); setDraft(undefined); }, [path, on]);
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus((s) => (s?.id === status.id ? undefined : s)), 5000);
    return () => clearTimeout(t);
  }, [status]);

  const say = (text: string, undo = false) => setStatus({ text, undo, id: Date.now() });

  const set = useCallback((next: string) => {
    applied.current = next;
    srcRef.current = next;
    propsRef.current?.onChange(next);
  }, []);

  const apply = useCallback<EditApi['apply']>((next, after) => {
    flushRef.current = undefined;
    const before = srcRef.current;
    if (next !== before) {
      const h = hist();
      h.undo.push({ before, after: next });
      if (h.undo.length > 300) h.undo.shift();
      h.redo = [];
      set(next);
    }
    setEditing(after?.open);
    setDraft(after?.draft);
    if (after?.status) say(after.status, true);
    bump();
  }, [hist, set]);

  const move = useCallback((dir: 'undo' | 'redo') => {
    const h = hist();
    const from = dir === 'undo' ? h.undo : h.redo;
    const top = from[from.length - 1];
    if (!top) { say(dir === 'undo' ? '되돌릴 것이 없습니다.' : '다시 할 것이 없습니다.'); return; }
    const want = dir === 'undo' ? top.after : top.before;
    if (want !== srcRef.current) {
      // 쓰기 화면에서 친 글과 섞이지 않게: 기록이 지금 글과 맞지 않으면 버린다
      h.undo = []; h.redo = [];
      say('쓰기 화면에서 고친 뒤라 읽기 화면 되돌리기 기록을 비웠습니다.');
      bump();
      return;
    }
    from.pop();
    (dir === 'undo' ? h.redo : h.undo).push(top);
    flushRef.current = undefined;
    setEditing(undefined); setDraft(undefined);
    set(dir === 'undo' ? top.before : top.after);
    say(dir === 'undo' ? '되돌렸습니다.' : '다시 했습니다.');
    bump();
  }, [hist, set]);

  /** 열린 칸을 반영한다. 쓸 수 없는 글이면 false(칸을 그대로 둔다) */
  const flush = useCallback(() => (flushRef.current ? flushRef.current() : true), []);

  const lines = useMemo(() => lineList(source), [source]);
  const unit = useMemo(() => indentUnit(source), [source]);
  const changed = useMemo(() => (props ? changedLines(props.saved, source) : new Set<number>()), [props?.saved, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const shared = useMemo(() => {
    const count = new Map<number, number>();
    for (const n of file.nodes) walk(n.body, (s) => count.set(s.line, (count.get(s.line) ?? 0) + 1));
    return new Set([...count].filter(([, c]) => c > 1).map(([l]) => l));
  }, [file]);

  const api: EditApi | undefined = props && on ? {
    source: () => srcRef.current,
    lines, unit, changed, shared, editing, draft, assist: props.assist,
    canEdit: (line, kind) => {
      if (shared.has(line)) return false;
      const l = lines[line - 1];
      if (l === undefined) return false;
      return kind === 'command' ? !!splitCommandLine(l) : !l.trimStart().startsWith('<<');
    },
    openLine: (line) => { if (!flush()) return; setDraft(undefined); setEditing({ line }); },
    openSlot: (slot, kind) => {
      if (!flush()) return;
      setEditing(undefined);
      if (kind === 'options') {
        apply(insertLines(srcRef.current, slot.at, optionsTemplate(slot.indent)), { open: { line: slot.at, selectAll: true } });
        return;
      }
      setDraft({ slot, kind });
    },
    close: () => { flushRef.current = undefined; setEditing(undefined); setDraft(undefined); },
    apply,
    register: (f) => { flushRef.current = f; },
  } : undefined;

  // 단축키: Ctrl+S 저장(열린 칸은 먼저 반영), 칸 밖에서 Ctrl+Z / Ctrl+Shift+Z·Ctrl+Y
  useEffect(() => {
    if (!props) return;
    const h = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 's' && !e.shiftKey) {
        e.preventDefault();
        if (!flush()) return;
        // 반영한 글이 buffer 에 들어간 다음 저장한다
        setTimeout(() => { const p = propsRef.current; if (p && p.source !== p.saved) p.onSave(); }, 0);
        return;
      }
      if (!on) return;
      const t = e.target;
      if (t instanceof Element && (t.closest('input, textarea, select, [contenteditable="true"], .cm-editor'))) return;
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); move('undo'); }
      else if ((k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey)) { e.preventDefault(); move('redo'); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [!!props, on, flush, move]); // eslint-disable-line react-hooks/exhaustive-deps

  const h = histories.get(path);
  return {
    api, status, clearStatus: () => setStatus(undefined),
    canUndo: !!h?.undo.length, canRedo: !!h?.redo.length,
    undo: () => move('undo'), redo: () => move('redo'),
  };
}

// ---------------- 위쪽 막대 ----------------

export function EditBar({ on, setOn, available, edit }: {
  on: boolean; setOn: (v: boolean) => void; available: boolean; edit: ReturnType<typeof useReadEdit>;
}) {
  if (!available) return null;
  return (
    <div className="re-bar" role="toolbar" aria-label="읽기 화면 고치기">
      <button type="button" role="switch" aria-checked={on} className={`re-switch ${on ? 'on' : ''}`} onClick={() => setOn(!on)}
        title={on ? '고치기 끄기: 줄을 누르면 쓰기 화면으로 갑니다' : '고치기 켜기: 이 화면에서 바로 줄을 고치고 넣습니다'}>
        <span className="re-switch-track" aria-hidden="true"><span className="re-switch-knob" /></span>
        <PenGlyph />고치기
      </button>
      <span className="re-bar-hint">
        {on ? <>줄을 누르면 고칩니다 · 줄 사이 <b>+</b> 로 넣기 · 저장 <kbd>Ctrl S</kbd></> : '켜면 이 화면에서 바로 대사를 고치고 넣을 수 있습니다'}
      </span>
      {edit.status && (
        <span className="re-status" role="status">
          {edit.status.text}
          {edit.status.undo && edit.canUndo && <button type="button" className="re-link" onClick={() => { edit.undo(); }}>되돌리기</button>}
        </span>
      )}
      <span className="grow" />
      {on && <>
        <button type="button" className="icon-btn tiny re-ur" onClick={edit.undo} disabled={!edit.canUndo} title="되돌리기 (Ctrl+Z)" aria-label="되돌리기"><UndoGlyph /></button>
        <button type="button" className="icon-btn tiny re-ur" onClick={edit.redo} disabled={!edit.canRedo} title="다시 하기 (Ctrl+Shift+Z)" aria-label="다시 하기"><UndoGlyph flip /></button>
      </>}
    </div>
  );
}

// ---------------- 줄 사이 + ----------------

const INSERT_ITEMS: { kind: InsertKind; label: string; detail: string; glyph: string }[] = [
  { kind: 'line', label: '대사', detail: '말하는 사람 + 글', glyph: '“' },
  { kind: 'narration', label: '해설', detail: '화자 없는 지문', glyph: '¶' },
  { kind: 'command', label: '명령', detail: '연출·게임 명령', glyph: '⟨⟩' },
  { kind: 'options', label: '선택지 묶음', detail: '고를 것 두 개', glyph: '▸' },
  { kind: 'if', label: '조건', detail: '만약 … 일 때만', glyph: '?' },
];

export function SlotRow({ slot, ed }: { slot: Slot; ed: EditApi }) {
  const [menu, setMenu] = useState(false);
  const key = slotKey(slot);
  if (ed.draft && slotKey(ed.draft.slot) === key) return <DraftEditor draft={ed.draft} ed={ed} />;
  return (
    <div className={`r-slot ${menu ? 'open' : ''}`}>
      <button type="button" className="r-slot-hit" aria-label="여기에 줄 넣기" aria-haspopup="menu" aria-expanded={menu}
        title="여기에 줄 넣기" onClick={(e) => { e.stopPropagation(); setMenu((m) => !m); }}>
        <span className="r-slot-line" aria-hidden="true" />
        <span className="r-slot-plus" aria-hidden="true">+</span>
      </button>
      {menu && <InsertMenu onPick={(k) => { setMenu(false); ed.openSlot(slot, k); }} onClose={() => setMenu(false)} />}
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
    <div className="re-menu" role="menu" aria-label="넣을 것" ref={box} onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        const items = [...(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        else if (/^[1-5]$/u.test(e.key)) { e.preventDefault(); onPick(INSERT_ITEMS[Number(e.key) - 1]!.kind); }
      }}>
      {INSERT_ITEMS.map((it, i) => (
        <button key={it.kind} type="button" role="menuitem" onClick={() => onPick(it.kind)}>
          <span className="re-menu-glyph" aria-hidden="true">{it.glyph}</span>
          <span className="re-menu-label">{it.label}</span>
          <span className="re-menu-detail">{it.detail}</span>
          <kbd aria-hidden="true">{i + 1}</kbd>
        </button>
      ))}
    </div>
  );
}

/** 선택지 상자 끝 '+ 선택지' */
export function AddOptionButton({ slot, ed, random }: { slot: Slot; ed: EditApi; random: boolean }) {
  if (ed.draft && slotKey(ed.draft.slot) === slotKey(slot)) return <DraftEditor draft={ed.draft} ed={ed} />;
  return (
    <button type="button" className="re-add-opt" onClick={(e) => { e.stopPropagation(); ed.openSlot(slot, 'option'); }}>
      + {random ? '무작위 줄 하나 더' : '선택지 하나 더'}
    </button>
  );
}

// ---------------- 새 줄(넣기 전) ----------------

function DraftEditor({ draft, ed }: { draft: Draft; ed: EditApi }) {
  const { slot, kind } = draft;
  const put = (lines: string[], after?: Parameters<EditApi['apply']>[1]) => {
    ed.apply(insertLines(ed.source(), slot.at, lines), after);
  };
  if (kind === 'command') {
    return (
      <CommandEditor initialName="" initialArgs="" assist={ed.assist} register={ed.register} isNew
        onCancel={ed.close} onCommit={(name, args) => put([makeCommand(slot.indent, name, args)])} />
    );
  }
  if (kind === 'if') {
    return (
      <ConditionEditor assist={ed.assist} register={ed.register} onCancel={ed.close}
        onCommit={(cond) => {
          const inner: Slot = { at: slot.at + 1, indent: slot.indent + ed.unit, prevSpeaker: slot.prevSpeaker };
          put(ifTemplate(slot.indent, cond), { draft: { slot: inner, kind: 'line' } });
        }} />
    );
  }
  const option = kind === 'option';
  return (
    <LineEditor variant={option ? 'option' : 'row'} isNew assist={ed.assist} register={ed.register}
      initialSpeaker={kind === 'line' ? slot.prevSpeaker ?? ed.assist.speakers[0]?.name ?? '' : ''}
      initialText="" focus={kind === 'line' && !slot.prevSpeaker && !ed.assist.speakers.length ? 'speaker' : 'text'}
      onCancel={ed.close}
      onCommit={(speaker, text) => put([makeDialogue(slot.indent, speaker, text, option ? (slot.marker ?? '-> ') : '')])} />
  );
}

// ---------------- 대사·선택지 고치는 칸 ----------------

/** 있는 줄을 고치는 칸 */
export function ExistingLineEditor({ line, ed, variant, extraDelete }: {
  line: number; ed: EditApi; variant: 'row' | 'option';
  /** 선택지면 본문까지 지운다: 마지막 줄 */
  extraDelete?: number;
}) {
  const raw = ed.lines[line - 1] ?? '';
  const p = splitLine(raw);
  const sp = splitSpeaker(p.body);
  const src = ed.source;
  const removeTo = extraDelete ?? line;
  return (
    <LineEditor variant={variant} assist={ed.assist} register={ed.register}
      initialSpeaker={sp.speaker ?? ''} initialText={sp.text} selectAll={ed.editing?.selectAll}
      kept={p.tail.trim()} isNew={false}
      deleteLabel={removeTo > line ? `이 선택지와 안쪽 ${removeTo - line}줄 지우기` : '이 줄 지우기'}
      onCancel={ed.close}
      onDelete={() => ed.apply(deleteLines(src(), line, removeTo), { status: removeTo > line ? '선택지를 지웠습니다.' : '줄을 지웠습니다.' })}
      onCommit={(speaker, text) => ed.apply(replaceLine(src(), line, setDialogue(raw, speaker || undefined, text)))} />
  );
}

interface LineEditorProps {
  variant: 'row' | 'option';
  assist: AssistContext;
  register: EditApi['register'];
  initialSpeaker: string;
  initialText: string;
  selectAll?: boolean;
  focus?: 'speaker' | 'text';
  /** 줄 끝에 그대로 두는 것(#line: 태그, 조건, 주석) */
  kept?: string;
  isNew: boolean;
  deleteLabel?: string;
  onCommit: (speaker: string, text: string) => void;
  onCancel: () => void;
  onDelete?: () => void;
}

function LineEditor(p: LineEditorProps) {
  const [speaker, setSpeaker] = useState(p.initialSpeaker);
  const [text, setText] = useState(p.initialText);
  const [error, setError] = useState<string>();
  const [varPick, setVarPick] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const speakerRef = useRef<HTMLInputElement>(null);
  const caret = useRef<[number, number]>([0, 0]);

  const traps = lineTraps(text);
  const colon = !speaker.trim() && narrationLooksLikeSpeaker(text);

  const tryCommit = (): boolean => {
    const t = text.replace(/\s+/gu, ' ').trim();
    const sProblem = speakerProblem(speaker);
    if (sProblem) { setError(sProblem); speakerRef.current?.focus(); return false; }
    if (!t) { setError(p.isNew ? '글을 적거나 Esc 로 그만두세요.' : '글이 비었습니다. 줄을 없애려면 휴지통 단추를 누르세요.'); return false; }
    p.onCommit(speaker.trim(), text);
    return true;
  };
  const commitRef = useRef(tryCommit);
  commitRef.current = tryCommit;
  const dirty = speaker !== p.initialSpeaker || text !== p.initialText;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // 다른 줄을 누르거나 Ctrl+S 를 하면: 바뀐 것이 있으면 반영, 없으면 그냥 닫기
  useEffect(() => {
    p.register(() => (dirtyRef.current ? commitRef.current() : (p.onCancel(), true)));
    return () => p.register(undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = p.focus === 'speaker' ? speakerRef.current : textRef.current;
    el?.focus();
    if (el === textRef.current && textRef.current) {
      const n = textRef.current.value.length;
      if (p.selectAll) textRef.current.select(); else textRef.current.setSelectionRange(n, n);
    }
    el?.scrollIntoView({ block: 'nearest' });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 글 칸 높이를 글에 맞춘다(여러 줄로 보이되 한 줄로 저장)
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const keys = (e: React.KeyboardEvent, from: 'speaker' | 'text') => {
    if (composing(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); tryCommit(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); p.onCancel(); }
    else if (e.key === 'Tab' && !e.shiftKey && from === 'speaker') { e.preventDefault(); textRef.current?.focus(); }
    else if (e.key === 'Tab' && from === 'text') { e.preventDefault(); speakerRef.current?.focus(); speakerRef.current?.select(); }
    else if (e.key === 'Backspace' && (e.ctrlKey || e.metaKey) && e.shiftKey && p.onDelete) { e.preventDefault(); p.onDelete(); }
  };

  const insertVar = (v: string) => {
    const name = v.startsWith('$') ? v : `$${v}`;
    const [a, b] = caret.current;
    const next = text.slice(0, a) + `{${name}}` + text.slice(b);
    setText(next); setVarPick(false);
    requestAnimationFrame(() => { const el = textRef.current; if (el) { el.focus(); const k = a + name.length + 2; el.setSelectionRange(k, k); } });
  };

  const fields = (
    <>
      <SpeakerField inputRef={speakerRef} value={speaker} onChange={(v) => { setSpeaker(v); setError(undefined); }}
        assist={p.assist} optional={p.variant === 'option'} onKey={(e) => keys(e, 'speaker')} onPicked={() => textRef.current?.focus()} />
      <textarea ref={textRef} className="re-text" value={text} rows={1} spellCheck={false}
        aria-label={p.variant === 'option' ? '선택지 글' : '대사 글'}
        placeholder={p.variant === 'option' ? '선택지 글' : speaker.trim() ? `${speaker.trim()}의 대사` : '해설(지문)'}
        onChange={(e) => { setText(e.target.value); setError(undefined); }}
        onSelect={(e) => { caret.current = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]; }}
        onKeyDown={(e) => keys(e, 'text')} />
    </>
  );

  return (
    <div className={`re-edit ${p.variant}`} onClick={(e) => e.stopPropagation()} role="group" aria-label={p.isNew ? '새 줄 쓰기' : '줄 고치기'}>
      <div className="re-fields">{p.variant === 'option' && <span className="r-opt-mark" aria-hidden="true">▸</span>}{fields}</div>
      <div className="re-foot">
        {(traps.length > 0 || colon) && (
          <div className="re-warn" role="alert">
            <span className="re-warn-text">
              {traps.map((t) => <span key={t.kind}>{t.message}</span>)}
              {colon && <span>해설에 : 가 있으면 그 앞이 화자 이름으로 읽힙니다. 말하는 사람을 고르거나 : 대신 다른 글자를 쓰세요.</span>}
            </span>
            {traps.length > 0 && (
              <button type="button" className="re-warn-fix" onClick={() => { setText(escapeTraps(text)); textRef.current?.focus(); }}
                title="# [ ] // 를 \# \[ \] \/\/ 처럼 막아서 게임에 글자 그대로 보이게 합니다">글자 그대로 넣기</button>
            )}
          </div>
        )}
        {error && <div className="re-error" role="alert">{error}</div>}
        <div className="re-actions">
          {p.kept && <span className="re-kept" title="줄 끝의 태그·조건·주석은 그대로 둡니다">그대로 둠 <code>{p.kept}</code></span>}
          <span className="grow" />
          <span className="re-pop-anchor">
            <button type="button" className="ghost small" onMouseDown={(e) => e.preventDefault()} onClick={() => setVarPick((v) => !v)}
              title="대사 안에 변수 값 넣기 {$이름}" aria-expanded={varPick}>{'{$}'} 변수</button>
            {varPick && (
              <Picker title="변수 넣기" placeholder="$이름으로 찾기" empty="선언한 변수가 없습니다."
                items={p.assist.variables.map((v) => ({ value: v }))}
                allowNew={{ label: (v) => `새 변수 ${v.startsWith('$') ? v : '$' + v} 넣기`, validate: (v) => (/^\$?[\p{L}_][\p{L}\p{N}_]*$/u.test(v) ? undefined : '변수 이름은 글자·숫자·_ 로 씁니다.') }}
                onPick={insertVar} onClose={() => { setVarPick(false); textRef.current?.focus(); }} />
            )}
          </span>
          {p.onDelete && (
            <button type="button" className="ghost small re-del" onClick={p.onDelete} title={`${p.deleteLabel ?? '지우기'} (Ctrl+Shift+Backspace) · Ctrl+Z 로 되돌림`} aria-label={p.deleteLabel ?? '지우기'}>
              <TrashGlyph />
            </button>
          )}
          <button type="button" className="ghost small" onClick={p.onCancel} title="그만두기 (Esc)">취소<kbd>Esc</kbd></button>
          <button type="button" className="primary small" onClick={tryCommit} title={p.isNew ? '넣기 (Enter)' : '고치기 (Enter)'}>{p.isNew ? '넣기' : '고치기'}<kbd>Enter</kbd></button>
        </div>
      </div>
    </div>
  );
}

/** 화자 고르기: 인물 카드·이미 쓴 화자 목록, 없음=해설, 새 이름도 된다 */
function SpeakerField({ value, onChange, assist, optional, onKey, onPicked, inputRef }: {
  value: string; onChange: (v: string) => void; assist: AssistContext; optional: boolean;
  onKey: (e: React.KeyboardEvent) => void; onPicked: () => void; inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string>();
  const [sel, setSel] = useState(-1);
  const listRef = useRef<HTMLDivElement>(null);
  const q = (query ?? '').trim().toLowerCase();
  const items = useMemo(() => {
    const all = [{ name: '', detail: optional ? '말하는 사람 없이' : '해설(화자 없음)' },
      ...assist.speakers.map((s) => ({ name: s.name, detail: s.card ? (s.desc || '인물 카드') : '이미 쓴 화자' }))];
    if (value && !all.some((a) => a.name === value)) all.push({ name: value, detail: '새 이름' });
    return q ? all.filter((a) => a.name && a.name.toLowerCase().includes(q)) : all;
  }, [assist.speakers, q, value, optional]);
  useEffect(() => { listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const pick = (name: string) => { onChange(name); setOpen(false); setQuery(undefined); setSel(-1); onPicked(); };
  const color = value.trim() ? speakerColor(value.trim()) : undefined;

  return (
    <span className="re-who">
      <input ref={inputRef} className="re-who-input" value={value} style={color ? { color } : undefined}
        placeholder={optional ? '화자(선택)' : '해설'} aria-label="말하는 사람" role="combobox" aria-expanded={open} aria-autocomplete="list"
        onFocus={(e) => { setOpen(true); setQuery(undefined); setSel(-1); e.currentTarget.select(); }}
        onBlur={() => { setOpen(false); setQuery(undefined); }}
        onChange={(e) => { onChange(e.target.value); setQuery(e.target.value); setOpen(true); setSel(-1); }}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setSel((s) => Math.min(items.length - 1, s + 1)); return; }
          if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); return; }
          if (e.key === 'Enter' && open && sel >= 0 && items[sel]) { e.preventDefault(); pick(items[sel]!.name); return; }
          if (e.key === 'Escape' && open && sel >= 0) { e.preventDefault(); e.stopPropagation(); setOpen(false); setSel(-1); return; }
          if (e.key === 'Tab' && !e.shiftKey) setOpen(false);
          onKey(e);
        }} />
      {open && items.length > 0 && (
        <div className="re-who-list" role="listbox" ref={listRef} aria-label="화자 목록">
          {items.map((it, k) => (
            <div key={it.name || '(없음)'} role="option" aria-selected={k === sel} className={`re-who-item ${k === sel ? 'on' : ''} ${it.name === value ? 'cur' : ''}`}
              onMouseEnter={() => setSel(k)} onMouseDown={(e) => { e.preventDefault(); pick(it.name); }}>
              <span className="re-who-name" style={it.name ? { color: speakerColor(it.name) } : undefined}>{it.name || '없음'}</span>
              <span className="re-who-detail">{it.detail}</span>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

// ---------------- 명령 고치는 칸 ----------------

export function ExistingCommandEditor({ line, ed }: { line: number; ed: EditApi }) {
  const raw = ed.lines[line - 1] ?? '';
  const c = splitCommandLine(raw)!;
  const src = ed.source;
  return (
    <CommandEditor initialName={c.name} initialArgs={c.args} assist={ed.assist} register={ed.register} isNew={false}
      kept={c.tail.trim()} onCancel={ed.close}
      onDelete={() => ed.apply(deleteLines(src(), line), { status: '명령 줄을 지웠습니다.' })}
      onCommit={(name, args) => ed.apply(replaceLine(src(), line, setCommand(raw, name, args)))} />
  );
}

function CommandEditor({ initialName, initialArgs, assist, register, isNew, kept, onCommit, onCancel, onDelete }: {
  initialName: string; initialArgs: string; assist: AssistContext; register: EditApi['register']; isNew: boolean; kept?: string;
  onCommit: (name: string, args: string) => void; onCancel: () => void; onDelete?: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [args, setArgs] = useState(initialArgs);
  const [pick, setPick] = useState(isNew);
  const [error, setError] = useState<string>();
  const argsRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLButtonElement>(null);
  const tryCommit = () => {
    const pr = commandNameProblem(name) ?? commandArgsProblem(args);
    if (pr) { setError(pr); return false; }
    onCommit(name.trim(), args);
    return true;
  };
  const commitRef = useRef(tryCommit); commitRef.current = tryCommit;
  const dirtyRef = useRef(false); dirtyRef.current = name !== initialName || args !== initialArgs;
  useEffect(() => {
    register(() => (dirtyRef.current && name ? commitRef.current() : (onCancel(), true)));
    if (!isNew) argsRef.current?.focus();
    return () => register(undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const items = [
    ...assist.commands.filter((c) => !(BUILTIN_COMMANDS as readonly string[]).includes(c)).map((c) => ({ value: c, detail: '게임 명령' })),
    { value: 'wait', detail: '기본 · 몇 초 쉬기' },
    { value: 'stop', detail: '기본 · 대화 끝내기' },
  ];
  const keys = (e: React.KeyboardEvent) => {
    if (composing(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); tryCommit(); }
    else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    else if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); nameRef.current?.focus(); }
    else if (e.key === 'Backspace' && (e.ctrlKey || e.metaKey) && e.shiftKey && onDelete) { e.preventDefault(); onDelete(); }
  };
  const hint = name === 'wait' ? '쉴 초. 예: 1.5' : name === 'stop' ? '인자 없음' : '예: "문 열림" (띄어 쓴 글은 따옴표로)';

  return (
    <div className="re-edit cmd" onClick={(e) => e.stopPropagation()} role="group" aria-label={isNew ? '새 명령 쓰기' : '명령 고치기'}>
      <div className="re-fields">
        <span className="re-who re-cmd-label">명령</span>
        <span className="re-cmd">
          <span className="re-pop-anchor">
            <button type="button" ref={nameRef} className={`re-cmd-name ${name ? '' : 'empty'}`} onClick={() => setPick((v) => !v)}
              aria-label={`명령 이름: ${name || '고르지 않음'}. 눌러서 고르기`} aria-expanded={pick}
              onKeyDown={(e) => { if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); argsRef.current?.focus(); } else if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}>
              {name || '명령 고르기'} <span aria-hidden="true">▾</span>
            </button>
            {pick && (
              <Picker title="명령 고르기" placeholder="명령 이름으로 찾기" items={items}
                hint={assist.commands.length ? undefined : 'story-studio.json 의 "명령" 에 게임 명령을 적어 두면 여기에 나옵니다.'}
                allowNew={{ label: (v) => `"${v}" 명령 쓰기`, validate: (v) => commandNameProblem(v) }}
                onPick={(v) => { setName(v); setPick(false); setError(undefined); requestAnimationFrame(() => argsRef.current?.focus()); }}
                onClose={() => { setPick(false); if (!name && isNew) onCancel(); else nameRef.current?.focus(); }} />
            )}
          </span>
          <input ref={argsRef} className="re-cmd-args" value={args} placeholder={hint} aria-label="명령 인자" spellCheck={false}
            onChange={(e) => { setArgs(e.target.value); setError(undefined); }} onKeyDown={keys} />
        </span>
      </div>
      <div className="re-foot">
        {error && <div className="re-error" role="alert">{error}</div>}
        <div className="re-actions">
          {kept && <span className="re-kept" title="줄 끝의 태그·주석은 그대로 둡니다">그대로 둠 <code>{kept}</code></span>}
          <span className="grow" />
          {onDelete && <button type="button" className="ghost small re-del" onClick={onDelete} title="이 명령 지우기 (Ctrl+Shift+Backspace) · Ctrl+Z 로 되돌림" aria-label="이 명령 지우기"><TrashGlyph /></button>}
          <button type="button" className="ghost small" onClick={onCancel}>취소<kbd>Esc</kbd></button>
          <button type="button" className="primary small" onClick={tryCommit} disabled={!name}>{isNew ? '넣기' : '고치기'}<kbd>Enter</kbd></button>
        </div>
      </div>
    </div>
  );
}

// ---------------- 조건 넣기 ----------------

function ConditionEditor({ assist, register, onCommit, onCancel }: {
  assist: AssistContext; register: EditApi['register']; onCommit: (cond: string) => void; onCancel: () => void;
}) {
  const [cond, setCond] = useState('');
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLInputElement>(null);
  const tryCommit = () => {
    const pr = conditionProblem(cond);
    if (pr) { setError(pr); ref.current?.focus(); return false; }
    onCommit(cond.trim());
    return true;
  };
  const commitRef = useRef(tryCommit); commitRef.current = tryCommit;
  const condRef = useRef(cond); condRef.current = cond;
  useEffect(() => {
    register(() => (condRef.current.trim() ? commitRef.current() : (onCancel(), true)));
    ref.current?.focus();
    return () => register(undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const addVar = (v: string) => {
    setCond((c) => (c.trim() ? `${c.trimEnd()} ${v}` : `${v} == `));
    requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  };
  return (
    <div className="re-edit cond" onClick={(e) => e.stopPropagation()} role="group" aria-label="조건 넣기">
      <div className="re-fields">
        <span className="re-who re-cmd-label">만약</span>
        <input ref={ref} className="re-cond-input" value={cond} placeholder="예: $만남_횟수 > 2  ·  $열쇠 == true" aria-label="조건" spellCheck={false}
          onChange={(e) => { setCond(e.target.value); setError(undefined); }}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === 'Enter') { e.preventDefault(); tryCommit(); }
            else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          }} />
      </div>
      <div className="re-foot">
        {assist.variables.length > 0 && (
          <div className="re-vars" aria-label="변수 고르기">
            {assist.variables.slice(0, 24).map((v) => <button type="button" key={v} className="re-var" onMouseDown={(e) => e.preventDefault()} onClick={() => addVar(v)}>{v}</button>)}
          </div>
        )}
        <div className="re-hint">같다 <code>==</code> · 다르다 <code>!=</code> · 크다 <code>&gt;</code> · 그리고 <code>and</code> · 또는 <code>or</code>. 넣으면 조건 안에 첫 대사를 바로 씁니다.</div>
        {error && <div className="re-error" role="alert">{error}</div>}
        <div className="re-actions">
          <span className="grow" />
          <button type="button" className="ghost small" onClick={onCancel}>취소<kbd>Esc</kbd></button>
          <button type="button" className="primary small" onClick={tryCommit}>넣기<kbd>Enter</kbd></button>
        </div>
      </div>
    </div>
  );
}

// ---------------- 작은 아이콘 ----------------

function Svg({ children, size = 14 }: { children: ReactNode; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
function TrashGlyph() { return <Svg><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></Svg>; }
function PenGlyph() { return <Svg size={13}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></Svg>; }
function UndoGlyph({ flip }: { flip?: boolean }) {
  return <span style={flip ? { transform: 'scaleX(-1)', display: 'inline-flex' } : { display: 'inline-flex' }}><Svg><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></Svg></span>;
}
