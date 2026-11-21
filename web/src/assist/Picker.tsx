// 삽입 단추 아래로 펼쳐지는 작은 고르기 목록. 글자로 거르고, 목록에 없는 이름을 새로 적을 수도 있다.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export interface PickItem { value: string; label?: string; detail?: string }

export interface PickerProps {
  title: string;
  hint?: ReactNode;
  items: PickItem[];
  placeholder: string;
  /** 목록에 없는 글을 그대로 쓸 수 있게 할 때: 쓸 수 없으면 까닭을 돌려준다 */
  allowNew?: { label: (v: string) => string; validate: (v: string) => string | undefined };
  empty?: string;
  onPick: (value: string) => void;
  onClose: () => void;
}

/** 한글 입력 중(조합 중) Enter 는 글자 확정이라 무시한다 */
export const composing = (e: React.KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

export function Picker({ title, hint, items, placeholder, allowNew, empty, onPick, onClose }: PickerProps) {
  const [text, setText] = useState('');
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const t = text.trim();
  const shown = useMemo(() => {
    const ql = t.toLowerCase();
    return items.filter((i) => !ql || i.value.toLowerCase().includes(ql) || (i.label ?? '').toLowerCase().includes(ql));
  }, [items, t]);
  const exact = shown.some((i) => i.value === t);
  const newError = allowNew && t && !exact ? allowNew.validate(t) : undefined;
  const canNew = !!(allowNew && t && !exact && !newError);
  const total = shown.length + (canNew ? 1 : 0);

  useEffect(() => { setSel(0); }, [t]);
  useEffect(() => {
    listRef.current?.querySelector('.assist-pick-item.on')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const choose = (k: number) => {
    if (k < shown.length) onPick(shown[k]!.value);
    else if (canNew) onPick(t);
  };

  return (
    <div className="assist-pop assist-picker" role="dialog" aria-label={title}>
      <div className="assist-pop-title">{title}</div>
      {hint && <div className="assist-pop-hint">{hint}</div>}
      <input autoFocus value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(total - 1, s + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
          else if (e.key === 'Enter') { e.preventDefault(); if (total) choose(sel); }
          else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        }} />
      <div className="assist-pick-list" ref={listRef}>
        {shown.map((i, k) => (
          <div key={i.value} className={`assist-pick-item ${k === sel ? 'on' : ''}`}
            onMouseEnter={() => setSel(k)} onMouseDown={(e) => { e.preventDefault(); choose(k); }}>
            <span className="assist-pick-label">{i.label ?? i.value}</span>
            {i.detail && <span className="assist-pick-detail">{i.detail}</span>}
          </div>
        ))}
        {canNew && (
          <div className={`assist-pick-item new ${sel === shown.length ? 'on' : ''}`}
            onMouseEnter={() => setSel(shown.length)} onMouseDown={(e) => { e.preventDefault(); choose(shown.length); }}>
            <span className="assist-pick-label">{allowNew!.label(t)}</span>
          </div>
        )}
        {newError && <div className="assist-pick-error">{newError}</div>}
        {!total && !newError && <div className="assist-pick-empty">{empty ?? '맞는 것이 없습니다.'}</div>}
      </div>
    </div>
  );
}
