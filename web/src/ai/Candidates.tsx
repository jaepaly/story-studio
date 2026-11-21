// 메모 카드 안 '후보' 묶음: 원래 줄 → 후보 줄(바뀐 글자 강조), 이유, 점검 경고, 넣기·손보고 넣기·다 버리기·다시 받기.
// 키보드: 묶음에 포커스가 있으면 1·2·3 으로 고르고 Enter 로 넣는다. E 는 고른 후보 손보기, Esc 는 그만두기.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../icons';
import type { NoteView } from '../notes/useNotes';
import { charDiff } from './textDiff';
import type { AiState, LiveSuggestion } from './useAi';

/** 줄 끝 태그(#line: 등)는 앱이 원래 줄에서 옮겨 붙이므로 비교에서 뺀다 */
const TAGS = /(\s+#[^\s#]+)+\s*$/u;

export function NoteAiSlot({ ai, n, focused }: { ai: AiState; n: NoteView; focused: boolean }) {
  const s = ai.suggestions.get(n.id);
  const pending = ai.pending.has(n.id);
  if (pending) {
    return (
      <div className="ai-cands loading" onClick={(e) => e.stopPropagation()} aria-live="polite">
        <span className="spinner sm" />{s ? '후보를 다시 받는 중…' : '후보를 받는 중…'}
      </div>
    );
  }
  if (!s) return null;
  return <Candidates ai={ai} n={n} s={s} focused={focused} />;
}

function Candidates({ ai, n, s, focused }: { ai: AiState; n: NoteView; s: LiveSuggestion; focused: boolean }) {
  const [pick, setPick] = useState(0);
  const [edit, setEdit] = useState<{ i: number; text: string }>();
  const [again, setAgain] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  const stale = ai.stale[n.id];
  const applying = ai.busy === 'apply:' + n.id;
  // 보낸 뒤 사용자가 그 줄을 고쳤으면 미리 알려 준다(넣으면 409)
  const drifted = !stale && n.resolved.current !== undefined && n.resolved.current.trim() !== s.original.trim();

  // 줄 표시(쓰기·읽기 화면)를 눌러 이 카드로 오면 후보 묶음에 포커스
  // (누른 곳의 마우스 처리가 끝난 뒤에 옮겨야 포커스가 남는다)
  useEffect(() => {
    if (!focused) return;
    const go = () => { const el = box.current; if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true }); };
    const t = [setTimeout(go, 30), setTimeout(go, 250)];
    return () => t.forEach(clearTimeout);
  }, [focused]);

  const put = async (text: string) => { if (await ai.apply(n.id, text)) setEdit(undefined); };
  const sendAgain = async () => {
    if (await ai.start('suggest', { noteIds: [n.id], extra: again ?? '', resumeJob: s.jobId })) setAgain(undefined);
  };

  return (
    <div ref={box} className="ai-cands" tabIndex={0} role="group"
      aria-label={`AI 후보 ${s.candidates.length}개. 1부터 ${s.candidates.length}까지 눌러 고르고 Enter 로 넣기`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
        const k = Number(e.key);
        if (k >= 1 && k <= s.candidates.length) { e.preventDefault(); setPick(k - 1); }
        else if (e.key === 'Enter' && s.candidates[pick] && !stale) { e.preventDefault(); put(s.candidates[pick]!.text); }
        else if ((e.key === 'e' || e.key === 'E') && s.candidates[pick]) { e.preventDefault(); setEdit({ i: pick, text: s.candidates[pick]!.text }); }
      }}>
      <div className="ai-cands-head">
        <Icon name="sparkle" size={13} />
        <b>{s.candidates.length ? `후보 ${s.candidates.length}개` : 'AI 의 말'}</b>
        <span className="grow" />
        {s.candidates.length > 1 && <span className="ai-keys" aria-hidden="true"><kbd>1</kbd>–<kbd>{s.candidates.length}</kbd> 고르기 · <kbd>Enter</kbd> 넣기</span>}
      </div>

      {stale && (
        <div className="ai-stale" role="alert">
          <Icon name="alert" size={13} /><span>{stale}</span>
          <button className="small" onClick={() => setAgain('')}>다시 받기</button>
        </div>
      )}
      {drifted && <div className="ai-drift"><Icon name="info" size={12} />보낸 뒤 이 줄이 바뀌었습니다. 넣으면 바뀐 줄 안내가 뜹니다.</div>}

      {s.comment && <p className="ai-comment">{s.comment}</p>}

      {s.candidates.length > 0 && <div className="ai-orig" title="보낼 때의 줄"><span className="ai-tag">원래</span><span className="ai-line">{s.original}</span></div>}
      <ol className="ai-list">
        {s.candidates.map((c, i) => (
          <CandidateRow key={i} i={i} original={s.original.replace(TAGS, '')} text={c.text} why={c.why} warnings={c.warnings}
            on={pick === i} disabled={applying || !!stale}
            editing={edit?.i === i ? edit.text : undefined}
            onPick={() => setPick(i)}
            onPut={() => put(c.text)}
            onEdit={() => setEdit({ i, text: c.text })}
            onEditChange={(t) => setEdit({ i, text: t })}
            onEditDone={(ok) => { if (ok && edit) put(edit.text); else { setEdit(undefined); box.current?.focus(); } }} />
        ))}
      </ol>

      {again !== undefined ? (
        <div className="ai-again">
          <input autoFocus value={again} placeholder="덧붙임 (예: 더 짧게, 존댓말로)" aria-label="다시 받을 때 덧붙일 말"
            onChange={(e) => setAgain(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendAgain(); } if (e.key === 'Escape') { e.preventDefault(); setAgain(undefined); box.current?.focus(); } }} />
          <button className="small primary" disabled={ai.current?.state === 'running' || !!ai.busy} onClick={sendAgain}><Icon name="send" size={12} />받기</button>
          <button className="small ghost" onClick={() => setAgain(undefined)}>그만두기</button>
        </div>
      ) : (
        <div className="ai-cands-foot">
          <button className="small ghost" onClick={() => ai.dismiss(n.id)} title="이 메모의 후보를 모두 버립니다(원고는 그대로)"><Icon name="x" size={12} />다 버리기</button>
          <button className="small ghost" onClick={() => setAgain('')} disabled={ai.current?.state === 'running'} title="같은 대화를 이어 후보를 다시 받습니다"><Icon name="refresh" size={12} />다시 받기</button>
        </div>
      )}
    </div>
  );
}

function CandidateRow({ i, original, text, why, warnings, on, disabled, editing, onPick, onPut, onEdit, onEditChange, onEditDone }: {
  i: number; original: string; text: string; why: string; warnings: string[]; on: boolean; disabled: boolean; editing?: string;
  onPick: () => void; onPut: () => void; onEdit: () => void; onEditChange: (t: string) => void; onEditDone: (ok: boolean) => void;
}) {
  const d = useMemo(() => charDiff(original, text), [original, text]);
  return (
    <li className={`ai-cand ${on ? 'on' : ''}`} onMouseEnter={onPick} aria-current={on || undefined}>
      <div className="ai-cand-main">
        <span className="ai-no" aria-hidden="true">{i + 1}</span>
        {editing === undefined ? (
          <div className="ai-cand-body">
            <div className="ai-line">{d.after.map((p, k) => p.kind === 'add' ? <mark key={k}>{p.text}</mark> : p.kind === 'same' ? <span key={k}>{p.text}</span> : null)}</div>
            {d.before.some((p) => p.kind === 'del' && p.text.trim()) && (
              <div className="ai-removed"><span className="ai-tag">빠짐</span>{d.before.filter((p) => p.kind === 'del' && p.text.trim()).map((p, k) => <s key={k}>{p.text.trim()}</s>)}</div>
            )}
            {why && <div className="ai-why">{why}</div>}
            {warnings.length > 0 && (
              <ul className="ai-warn">{warnings.map((w, k) => <li key={k}><Icon name="alert" size={12} />{w}</li>)}</ul>
            )}
          </div>
        ) : (
          <div className="ai-cand-body">
            <input autoFocus className="ai-edit" value={editing} aria-label={`후보 ${i + 1} 손보기`}
              onChange={(e) => onEditChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEditDone(true); } if (e.key === 'Escape') { e.preventDefault(); onEditDone(false); } }} />
            <div className="ai-why">Enter 넣기 · Esc 그만두기</div>
          </div>
        )}
      </div>
      <div className="ai-cand-actions">
        {editing === undefined ? <>
          <button className="small primary" disabled={disabled} onClick={onPut} aria-label={`후보 ${i + 1} 넣기`}>넣기</button>
          <button className="small ghost" disabled={disabled} onClick={onEdit} aria-label={`후보 ${i + 1} 손보고 넣기`}>손보고 넣기</button>
        </> : <>
          <button className="small primary" disabled={disabled || !editing.trim()} onClick={() => onEditDone(true)}>넣기</button>
          <button className="small ghost" onClick={() => onEditDone(false)}>그만두기</button>
        </>}
      </div>
    </li>
  );
}
