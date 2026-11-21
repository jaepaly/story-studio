// 오른쪽 패널 '메모' 탭: 새 메모 입력 칸, 상태별 목록, 반영됨·닫기·다시 열기·답·지우기.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ANCHOR_LABEL, type NoteStatus } from '../../../src/notes';
import type { NoteView, NotesState } from './useNotes';
import { NoteIcon } from './ReadNoteButton';
import { usePersistent } from '../prefs';
import type { AiState } from '../ai/useAi';
import { NoteAiSlot } from '../ai/Candidates';

type Filter = NoteStatus | '전체';
const FILTERS: Filter[] = ['열림', '반영됨', '닫힘', '전체'];

interface Props {
  state: NotesState;
  current?: string;
  onJump: (file: string, line: number) => void;
  onOpenFile: (file: string, line: number) => void;
  /** AI 연결(ai/): 열린 메모 고르기 칸과 카드 안 후보 */
  ai?: AiState;
  /** 메모 탭 위쪽 AI 막대. 지금 보이는 열린 메모를 받는다('모두 고르기' 대상) */
  aiBar?: (visibleOpen: NoteView[]) => ReactNode;
}

export function NotesPanel({ state, current, onJump, onOpenFile, ai, aiBar }: Props) {
  const { data, notes, counts, draft, focusId } = state;
  const [filter, setFilter] = usePersistent<Filter>('ss.notes.filter', '열림');
  const [onlyFile, setOnlyFile] = usePersistent('ss.notes.onlyFile', false);
  const listRef = useRef<HTMLDivElement>(null);

  // 다른 곳(줄 표시)에서 메모를 고르면 그 메모가 보이게
  useEffect(() => {
    if (!focusId) return;
    const n = notes.find((x) => x.id === focusId);
    if (n && filter !== '전체' && n.status !== filter) setFilter(n.status);
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-note="${focusId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = notes
    .filter((n) => filter === '전체' || n.status === filter)
    .filter((n) => !onlyFile || n.file === current)
    .sort((a, b) => (a.file === b.file ? a.resolved.line - b.resolved.line : a.file < b.file ? -1 : 1));

  return (
    <>
      {aiBar?.(shown.filter((n) => n.status === '열림'))}
      <div className="seg sm">
        {FILTERS.map((f) => (
          <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
            {f}<span className={`seg-count ${f === '열림' && counts.열림 ? 'note-open' : f === '반영됨' && counts.반영됨 ? 'note-done' : ''}`}>{f === '전체' ? notes.length : counts[f]}</span>
          </button>
        ))}
      </div>
      <label className="notes-only">
        <input type="checkbox" checked={onlyFile} onChange={(e) => setOnlyFile(e.target.checked)} />지금 연 파일만
      </label>

      {data && data.errors.length > 0 && (
        <div className="notes-err">
          <b>{data.path} 모양이 어긋났습니다</b>
          {data.errors.slice(0, 3).map((e, i) => <div key={i}>{e.line}번째 줄: {e.message}</div>)}
          <div>고치기 전에는 메모를 바꾸지 않습니다(덮어쓰지 않음).</div>
          <button className="small" onClick={() => onOpenFile(data.path, data.errors[0]!.line)}>파일 열어 고치기</button>
        </div>
      )}

      <div className="list" ref={listRef}>
        {draft && <Composer state={state} />}
        {shown.map((n) => <NoteCard key={n.id} n={n} state={state} focused={n.id === focusId} onJump={onJump} ai={ai} />)}
        {!draft && shown.length === 0 && (
          <div className="notes-empty">
            <NoteIcon size={20} />
            {notes.length === 0
              ? <p>아직 메모가 없습니다. 읽기 화면에서 줄에 마우스를 올려 <b>메모</b>를 누르거나, 쓰기 화면에서 <kbd>Alt M</kbd> 을 누르세요.</p>
              : <p>{filter === '전체' ? '' : `${filter} 상태인 `}메모가 없습니다{onlyFile ? ' (지금 연 파일)' : ''}.</p>}
            {notes.length === 0 && <p className="muted">메모는 <code>{data?.path ?? '메모.md'}</code> 에 남고, 에이전트는 <code>story-studio 메모</code> 로 읽습니다.</p>}
          </div>
        )}
      </div>
    </>
  );
}

function Composer({ state }: { state: NotesState }) {
  const { draft, setDraft, add, busy } = state;
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, [draft?.file, draft?.line]);
  if (!draft) return null;
  const submit = async () => { if (text.trim() && (await add(text))) setText(''); };
  return (
    <div className="note-card composer">
      <div className="note-where"><b>{draft.node ?? draft.file.split('/').pop()}</b>{draft.file.split('/').pop()}:{draft.line}</div>
      <div className="note-anchor">{draft.anchor || <span className="muted">(빈 줄)</span>}</div>
      <textarea ref={ref} value={text} rows={3} placeholder="무엇을 어떻게 고치면 좋을지 적어 주세요"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
          if (e.key === 'Escape') { e.preventDefault(); setDraft(undefined); }
        }} />
      <div className="note-actions">
        <button className="primary small" disabled={!text.trim() || busy} onClick={submit}>메모 남기기<kbd>Ctrl Enter</kbd></button>
        <button className="ghost small" onClick={() => setDraft(undefined)}>그만두기</button>
      </div>
    </div>
  );
}

function NoteCard({ n, state, focused, onJump, ai }: { n: NoteView; state: NotesState; focused: boolean; onJump: (file: string, line: number) => void; ai?: AiState }) {
  const { send, busy, setFocusId } = state;
  const [mode, setMode] = useState<'reply' | 'edit' | 'delete'>();
  const [text, setText] = useState('');
  const r = n.resolved;
  const status = (s: NoteStatus) => send({ op: 'status', id: n.id, status: s, rev: n.rev });
  const submit = async () => {
    if (!text.trim()) return;
    const ok = mode === 'reply'
      ? await send({ op: 'reply', id: n.id, text, author: '사용자' })
      : await send({ op: 'edit', id: n.id, text, rev: n.rev });
    if (ok) { setMode(undefined); setText(''); }
  };
  return (
    <div className={`note-card ${focused ? 'focused' : ''} st-${n.status} ${ai?.suggestions.has(n.id) ? 'has-ai' : ''} ${ai?.selected.has(n.id) ? 'picked' : ''}`} data-note={n.id}
      onClick={() => { setFocusId(n.id); if (!r.missingFile) onJump(n.file, r.line); }} title={r.missingFile ? '파일이 없습니다' : '눌러서 그 줄로 가기'}>
      <div className="note-head">
        {ai && n.status === '열림' && (
          <input type="checkbox" className="note-pick" checked={ai.selected.has(n.id)} aria-label={`이 메모를 AI 에게 보낼 것으로 고르기 (${n.id})`}
            onClick={(e) => e.stopPropagation()} onChange={() => ai.toggle(n.id)} />
        )}
        <span className={`note-pill st-${n.status}`}>{n.status}</span>
        <span className="note-where"><b>{n.node ?? n.file.split('/').pop()}</b>{n.file.split('/').pop()}:{r.line}</span>
        <span className="grow" />
        <span className="note-id" title="에이전트에게 알려 줄 id">{n.id}</span>
      </div>

      {r.missingFile && <div className="note-state lost">파일이 없습니다: {n.file}</div>}
      {!r.missingFile && r.state === 'changed' && (
        <div className="note-diff" title="메모를 붙인 뒤 이 줄이 바뀌었습니다">
          <div className="before"><span>전</span>{n.anchor}</div>
          <div className="after"><span>후</span>{r.current}</div>
        </div>
      )}
      {!r.missingFile && r.state === 'lost' && (
        <div className="note-state lost" title="메모를 붙인 줄을 찾지 못해 가장 가까운 줄을 보입니다">
          {ANCHOR_LABEL.lost} · 붙일 때 줄: <s>{n.anchor}</s>
        </div>
      )}
      {!r.missingFile && (r.state === 'ok' || r.state === 'moved') && <div className="note-anchor">{r.current || <span className="muted">(빈 줄)</span>}</div>}

      <div className="note-text">{n.text}</div>
      {n.replies.length > 0 && (
        <div className="note-replies">
          {n.replies.map((rep, i) => (
            <div key={i} className={`note-reply ${rep.author === '에이전트' ? 'agent' : ''}`}>
              <div className="note-reply-meta">{rep.author ?? '답'} · {rep.at}</div>
              <div className="note-reply-text">{rep.text}</div>
            </div>
          ))}
        </div>
      )}
      <div className="note-meta">{n.author ?? '쓴 사람 모름'} · {n.createdAt}</div>
      {ai && <NoteAiSlot ai={ai} n={n} focused={focused} />}

      {/* 단추를 눌러도 줄로 가지 않게 */}
      <div className="note-actions" onClick={(e) => e.stopPropagation()}>
        {mode === 'delete' ? <>
          <span className="note-confirm">이 메모를 지울까요?</span>
          <button className="small danger" disabled={busy} onClick={() => send({ op: 'delete', id: n.id, rev: n.rev })}>지우기</button>
          <button className="ghost small" onClick={() => setMode(undefined)}>그만두기</button>
        </> : mode ? <div className="note-input">
          <textarea autoFocus rows={2} value={text} placeholder={mode === 'reply' ? '답 쓰기' : '메모 고치기'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
              if (e.key === 'Escape') { e.preventDefault(); setMode(undefined); }
            }} />
          <div className="note-actions">
            <button className="primary small" disabled={!text.trim() || busy} onClick={submit}>{mode === 'reply' ? '답 달기' : '고치기'}</button>
            <button className="ghost small" onClick={() => setMode(undefined)}>그만두기</button>
          </div>
        </div> : <>
          {n.status === '열림' && <button className="small" disabled={busy} onClick={() => status('반영됨')} title="고쳤다고 표시">반영됨</button>}
          {n.status === '반영됨' && <button className="small primary" disabled={busy} onClick={() => status('닫힘')} title="고친 것을 확인했으면 닫습니다">확인하고 닫기</button>}
          {n.status === '열림' && <button className="small ghost" disabled={busy} onClick={() => status('닫힘')}>닫기</button>}
          {n.status !== '열림' && <button className="small ghost" disabled={busy} onClick={() => status('열림')} title="다시 고쳐 달라고 엽니다. 지금 줄이 새 기준이 됩니다">다시 열기</button>}
          <span className="grow" />
          <button className="small ghost" onClick={() => { setMode('reply'); setText(''); }}>답</button>
          <button className="small ghost" onClick={() => { setMode('edit'); setText(n.text); }}>고치기</button>
          <button className="small ghost" onClick={() => setMode('delete')}>지우기</button>
        </>}
      </div>
    </div>
  );
}
