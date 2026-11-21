// 블록 편집기의 칸들: 화자 고르기, 대사 글 칸(변수 자리 표시), 고르기 단추, 조건 칸.
// 칸은 친 대로 바로 글에 반영(onEdit)하고, 글이 바깥에서 바뀌면(되돌리기 등) 칸도 따라 바뀐다.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  formatCondition, parseSimpleCondition, valueFromDisplay, valueToDisplay, type SimpleCondition,
} from '../../../src/yarn/blockEdit';
import { conditionProblem } from '../../../src/yarn/lineEdit';
import type { AssistContext } from '../assist/context';
import { composing, Picker, type PickItem } from '../assist/Picker';
import { speakerColor } from '../util';

/** 칸 값과 글의 값 맞추기: 사람이 친 값은 그대로 두고, 글이 다른 값으로 바뀌었을 때만 칸을 바꾼다 */
export function useSynced(value: string, norm: (v: string) => string = (v) => v) {
  const [local, setLocal] = useState(value);
  const expected = useRef(value);
  useEffect(() => {
    if (value !== expected.current) { setLocal(value); expected.current = value; }
  }, [value]);
  const set = (v: string) => { setLocal(v); expected.current = norm(v); };
  /** 글로 보내지 않을 값(빈 칸 등): 바깥 값이 그대로면 칸만 바꾼다 */
  const setOnly = (v: string) => setLocal(v);
  const reset = () => { setLocal(value); expected.current = value; };
  return [local, set, setOnly, reset] as const;
}

export const normText = (v: string) => v.replace(/\s*[\r\n]+\s*/gu, ' ').trim();

// ---------------- 대사 글 칸 ----------------

/** 대사 글 칸: 글자 그대로 쓰는 textarea 뒤에 같은 글을 그려 {$변수} 자리에 바탕색을 깐다(글자 폭은 그대로) */
export function TextField({ value, placeholder, label, className = '', onEdit, onKey, onBlur, inputRef, field = 'text', readOnlyHint }: {
  value: string; placeholder?: string; label: string; className?: string;
  onEdit: (v: string) => void;
  onKey?: (e: React.KeyboardEvent<HTMLTextAreaElement>, local: string) => void;
  onBlur?: (local: string, e: React.FocusEvent) => void;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  field?: string;
  readOnlyHint?: string;
}) {
  const [local, set] = useSynced(value, normText);
  const parts = useMemo(() => local.split(/(\{[^{}]*\})/u), [local]);
  return (
    <span className={`bk-tf ${className}`}>
      <span className="bk-tf-mirror" aria-hidden="true">
        {parts.map((p, i) => (p.startsWith('{') && p.endsWith('}') && p.length > 2 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
        {'​'}
      </span>
      <textarea ref={inputRef} data-f={field} className="bk-tf-input" value={local} rows={1} spellCheck={false}
        aria-label={label} placeholder={placeholder} title={readOnlyHint}
        onChange={(e) => { const v = e.target.value.replace(/[\r\n]+/gu, ' '); set(v); onEdit(v); }}
        // 한글 조합 중의 Enter·Backspace 는 입력기 몫이다(여기서 받으면 마지막 글자가 겹치거나 사라진다)
        onKeyDown={(e) => { if (composing(e)) return; onKey?.(e, local); }}
        onBlur={(e) => onBlur?.(local, e)} />
    </span>
  );
}

/** 한 줄 글 칸(명령 인자, 값, 주석, 원문 줄). 친 대로 onEdit */
export function LineInput({ value, onEdit, className = '', label, placeholder, field = 'text', onKey, mono, check, onBlur }: {
  value: string; onEdit: (v: string) => void; className?: string; label: string; placeholder?: string; field?: string;
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>, local: string) => void; mono?: boolean;
  /** 쓸 수 없는 값이면 까닭(글로 보내지 않고 칸 아래에 알린다) */
  check?: (v: string) => string | undefined;
  onBlur?: () => void;
}) {
  const [local, set, setOnly, reset] = useSynced(value);
  const problem = check?.(local);
  return (
    <span className={`bk-li ${className}`}>
      <input data-f={field} className={`bk-li-input ${mono ? 'mono' : ''} ${problem ? 'bad' : ''}`} value={local} aria-label={label}
        placeholder={placeholder} spellCheck={false} size={Math.max(4, Math.min(48, local.length + 1))}
        aria-invalid={!!problem}
        onChange={(e) => { const v = e.target.value; if (check?.(v)) setOnly(v); else { set(v); onEdit(v); } }}
        onKeyDown={(e) => { if (composing(e)) return; if (e.key === 'Escape' && problem) { e.preventDefault(); reset(); } onKey?.(e, local); }}
        onBlur={() => { if (problem) reset(); onBlur?.(); }}
        title={problem} />
      {problem && <span className="bk-li-problem" role="alert">{problem}</span>}
    </span>
  );
}

// ---------------- 화자 고르기 ----------------

/**
 * 화자 칸: 이름이 글자처럼 보이고, 들어가면 목록이 펼쳐진다. 치면 거르고, Enter 로 고른다(없는 이름은 '새 이름').
 * 고르지 않고 나가면 원래 화자로 돌아간다. '없음' 을 고르면 해설.
 */
export function SpeakerField({ value, assist, onPick, onKey, optional, field = 'who', onPicked }: {
  value: string | undefined; assist: AssistContext; onPick: (name: string | undefined) => void;
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => void; optional?: boolean; field?: string;
  /** 목록에서 고른 뒤(글 칸으로 넘어가기) */
  onPicked?: () => void;
}) {
  const cur = value ?? '';
  const [text, setText] = useState(cur);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!open) setText(cur); }, [cur, open]);
  const q = typed ? text.trim().toLowerCase() : '';
  const items = useMemo(() => {
    const all = [{ name: '', detail: optional ? '말하는 사람 없이' : '해설 (화자 없음)' },
      ...assist.speakers.map((s) => ({ name: s.name, detail: s.card ? (s.desc || '인물 카드') : '이미 쓴 화자' }))];
    if (cur && !all.some((a) => a.name === cur)) all.push({ name: cur, detail: '이 줄의 화자' });
    const shown = q ? all.filter((a) => a.name && a.name.toLowerCase().includes(q)) : all;
    const t = text.trim();
    if (typed && t && !all.some((a) => a.name === t) && !/[:#[\]{}<>\\]|\/\//u.test(t)) shown.push({ name: t, detail: '새 이름으로 쓰기' });
    return shown;
  }, [assist.speakers, q, cur, optional, typed, text]);
  useEffect(() => { setSel(Math.max(0, items.findIndex((i) => i.name === (typed ? undefined : cur)))); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (typed) setSel(0); }, [text, typed]);
  useEffect(() => { listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [sel, open]);
  const pick = (name: string) => {
    setOpen(false); setTyped(false); setText(name);
    if (name !== cur) onPick(name || undefined);
  };
  const color = cur ? speakerColor(cur) : undefined;
  return (
    <span className="bk-who">
      <input ref={inputRef} data-f={field} className={`bk-who-input ${cur ? '' : 'none'}`} value={text} style={color && !typed ? { color } : undefined}
        placeholder={optional ? '화자' : '해설'} aria-label="말하는 사람 (치면 찾기)" role="combobox" aria-expanded={open} aria-autocomplete="list"
        spellCheck={false}
        onFocus={(e) => { setOpen(true); setTyped(false); e.currentTarget.select(); }}
        onBlur={() => { setOpen(false); setTyped(false); setText(cur); }}
        onChange={(e) => { setText(e.target.value); setTyped(true); setOpen(true); }}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === 'ArrowDown' && open) { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); return; }
          if (e.key === 'ArrowUp' && open) { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); return; }
          if (e.key === 'Enter' && open && items[sel]) { e.preventDefault(); e.stopPropagation(); pick(items[sel]!.name); onPicked?.(); return; }
          if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setTyped(false); setText(cur); return; }
          onKey?.(e);
        }} />
      {open && items.length > 0 && (
        <div className="bk-pop bk-who-list" role="listbox" ref={listRef} aria-label="화자 목록">
          {items.map((it, k) => (
            <div key={(it.name || '(없음)') + k} role="option" aria-selected={k === sel} className={`bk-pop-item ${k === sel ? 'on' : ''} ${it.name === cur ? 'cur' : ''}`}
              onMouseEnter={() => setSel(k)} onMouseDown={(e) => { e.preventDefault(); pick(it.name); onPicked?.(); }}>
              <span className="bk-pop-name" style={it.name ? { color: speakerColor(it.name) } : undefined}>{it.name || '없음'}</span>
              <span className="bk-pop-detail">{it.detail}</span>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

// ---------------- 고르기 단추(명령 이름, 변수, 노드) ----------------

export function PickButton({ value, empty, title, items, placeholder, allowNew, onPick, className = '', field = 'pick', hint, openNow, onClose, label }: {
  value: string; empty: string; title: string; items: PickItem[]; placeholder: string;
  allowNew?: { label: (v: string) => string; validate: (v: string) => string | undefined };
  onPick: (v: string) => void; className?: string; field?: string; hint?: ReactNode;
  /** 처음부터 펼쳐 두기(새 블록) */
  openNow?: boolean; onClose?: () => void; label: string;
}) {
  const [open, setOpen] = useState(!!openNow);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <span className="bk-pick">
      <button ref={btn} type="button" data-f={field} className={`bk-pick-btn ${value ? '' : 'is-empty'} ${className}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={`${label}: ${value || '고르지 않음'}. 눌러서 고르기`} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}>
        <span className="bk-pick-val">{value || empty}</span><span className="bk-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <Picker title={title} placeholder={placeholder} items={items} allowNew={allowNew} hint={hint}
          onPick={(v) => { setOpen(false); onPick(v); }}
          onClose={() => { setOpen(false); onClose?.(); requestAnimationFrame(() => btn.current?.focus()); }} />
      )}
    </span>
  );
}

export const varItems = (assist: AssistContext): PickItem[] => assist.variables.map((v) => ({ value: v }));
export const VAR_NEW = {
  label: (v: string) => `새 변수 ${v.startsWith('$') ? v : '$' + v}`,
  validate: (v: string) => (/^\$?[\p{L}_][\p{L}\p{N}_]*$/u.test(v.trim()) ? undefined : '변수 이름은 글자·숫자·_ 로 씁니다(띄어쓰기 없이).'),
};
export const asVar = (v: string) => (v.trim().startsWith('$') ? v.trim() : `$${v.trim()}`);

// ---------------- 조건 칸 ----------------

const OPS: { op: string; label: string }[] = [
  { op: '==', label: '이(가) 같으면' },
  { op: '!=', label: '이(가) 다르면' },
  { op: '>', label: '보다 크면' },
  { op: '>=', label: '이상이면' },
  { op: '<', label: '보다 작으면' },
  { op: '<=', label: '이하이면' },
  { op: 'true', label: '이(가) 참이면' },
  { op: 'false', label: '이(가) 거짓이면' },
];

/**
 * 조건 칸: [변수▾][셈▾][값] 을 채우면 조건 글을 만든다. 칸으로 나눌 수 없는 조건은 '글로' 고친다.
 * 다 채웠을 때만 onCommit(조건 글). 값이 "글" 이면 따옴표는 알아서 붙인다.
 */
export function CondFields({ value, assist, onCommit, onKey, autoFocus, field = 'cond' }: {
  value: string | undefined; assist: AssistContext; onCommit: (cond: string) => void;
  onKey?: (e: React.KeyboardEvent) => void; autoFocus?: boolean; field?: string;
}) {
  const parsed = parseSimpleCondition(value);
  const [mode, setMode] = useState<'simple' | 'text'>(value && !parsed ? 'text' : 'simple');
  const [c, setC] = useState<SimpleCondition>(parsed ?? { variable: '', op: '==', value: '' });
  const [valText, setValText] = useState(parsed ? valueToDisplay(parsed.value) : '');
  const asText = useRef(!!parsed && /^"/u.test(parsed.value));
  const [text, setText] = useState(value ?? '');
  const last = useRef(value);
  // 글이 바깥에서 바뀌면 칸도
  useEffect(() => {
    if (value === last.current) return;
    last.current = value;
    const p = parseSimpleCondition(value);
    setText(value ?? '');
    if (p) { setC(p); setValText(valueToDisplay(p.value)); asText.current = /^"/u.test(p.value); setMode((m) => m); } else if (value) setMode('text');
  }, [value]);
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (autoFocus) box.current?.querySelector<HTMLElement>('[data-f]')?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const send = (next: SimpleCondition, vt: string) => {
    if (!next.variable) return;
    const needValue = next.op !== 'true' && next.op !== 'false';
    if (needValue && !vt.trim() && !asText.current) return;
    const cond = formatCondition({ ...next, value: needValue ? valueFromDisplay(vt, asText.current) : '' });
    last.current = cond;
    onCommit(cond);
  };
  const needValue = c.op !== 'true' && c.op !== 'false';

  if (mode === 'text') {
    const problem = conditionProblem(text);
    return (
      <span className="bk-cond" ref={box}>
        <input data-f={field} className={`bk-li-input mono bk-cond-text ${problem && text ? 'bad' : ''}`} value={text} aria-label="조건(글로)" spellCheck={false}
          placeholder="$만남 > 2 and $열쇠" size={Math.max(12, text.length + 1)}
          onChange={(e) => { setText(e.target.value); if (!conditionProblem(e.target.value)) { last.current = e.target.value.trim(); onCommit(e.target.value.trim()); } }}
          onKeyDown={(e) => { if (!composing(e)) onKey?.(e); }} />
        {parseSimpleCondition(text) && <button type="button" className="bk-mini" onClick={() => { const p = parseSimpleCondition(text)!; setC(p); setValText(valueToDisplay(p.value)); asText.current = /^"/u.test(p.value); setMode('simple'); }} title="칸으로 나눠 채우기">칸으로</button>}
      </span>
    );
  }
  return (
    <span className="bk-cond" ref={box}>
      <PickButton value={c.variable} empty="변수 고르기" title="어떤 변수를 볼까요" label="조건 변수" items={varItems(assist)} placeholder="$이름으로 찾기"
        allowNew={VAR_NEW} field={field} className="var"
        onPick={(v) => { const n = { ...c, variable: asVar(v) }; setC(n); send(n, valText); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(needValue ? '.bk-cond-val input' : 'select')?.focus()); }} />
      <select className="bk-select" value={c.op} aria-label="견주는 방법"
        onChange={(e) => { const n = { ...c, op: e.target.value }; setC(n); send(n, valText); }}
        onKeyDown={(e) => onKey?.(e)}>
        {OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
      </select>
      {needValue && (
        <span className="bk-cond-val">
          <input className="bk-li-input" value={valText} aria-label="값" placeholder="값 (예: 패, 3)" spellCheck={false} size={Math.max(6, valText.length + 1)}
            onChange={(e) => { setValText(e.target.value); send(c, e.target.value); }}
            onKeyDown={(e) => { if (!composing(e)) onKey?.(e); }} />
        </span>
      )}
      <button type="button" className="bk-mini" onClick={() => { setText(value ?? (c.variable ? formatCondition({ ...c, value: valueFromDisplay(valText, asText.current) }) : '')); setMode('text'); }}
        title="and·or 처럼 복잡한 조건은 글로 씁니다">글로</button>
    </span>
  );
}

// ---------------- 작은 아이콘 ----------------

function Svg({ children, size = 14 }: { children: ReactNode; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
export function TrashGlyph() { return <Svg size={13}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></Svg>; }
export function GripGlyph() {
  return <svg width={10} height={14} viewBox="0 0 10 14" aria-hidden="true" fill="currentColor"><circle cx="2.5" cy="2.5" r="1.3" /><circle cx="7.5" cy="2.5" r="1.3" /><circle cx="2.5" cy="7" r="1.3" /><circle cx="7.5" cy="7" r="1.3" /><circle cx="2.5" cy="11.5" r="1.3" /><circle cx="7.5" cy="11.5" r="1.3" /></svg>;
}
export function ChevronGlyph({ open }: { open: boolean }) {
  return <span className={`bk-chev ${open ? 'open' : ''}`}><Svg size={13}><path d="m9 6 6 6-6 6" /></Svg></span>;
}
export function UndoGlyph({ flip }: { flip?: boolean }) {
  return <span style={{ display: 'inline-flex', transform: flip ? 'scaleX(-1)' : undefined }}><Svg><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></Svg></span>;
}
export function PenGlyph() { return <Svg size={12}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></Svg>; }
