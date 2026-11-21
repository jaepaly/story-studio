// 쓰기 탭(.yarn): 왼쪽 블록 편집기 + 오른쪽 Yarn 원고(자동으로 만들어지는 글). 보기: 블록 | 나란히 | 글만.
// 원본은 buffer 글 하나다. 블록을 고치면 그 글이 바뀌고, 오른쪽 원고는 그 글을 그대로 보여 준다.
import { useCallback, useState } from 'react';
import type { Extension } from '@codemirror/state';
import type { Diagnostic } from '../../../src/yarn/ast';
import type { AssistContext } from '../assist/context';
import type { ReadNotes } from '../notes/ReadNoteButton';
import { Editor } from '../Editor';
import { usePersistent } from '../prefs';
import { BlockEditor } from './BlockEditor';

export type WriteMode = '블록' | '나란히' | '글만';
export const WRITE_MODES: { id: WriteMode; hint: string }[] = [
  { id: '블록', hint: '블록으로만 쓰기' },
  { id: '나란히', hint: '블록으로 쓰고 오른쪽에서 Yarn 원고 보기' },
  { id: '글만', hint: 'Yarn 글을 직접 쓰기(문법을 아는 분)' },
];

export function WriteModeSwitch({ mode, setMode }: { mode: WriteMode; setMode: (m: WriteMode) => void }) {
  return (
    <div className="bk-modes" role="radiogroup" aria-label="쓰기 보기">
      {WRITE_MODES.map((m) => (
        <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)} title={m.hint}>
          {m.id}
        </button>
      ))}
    </div>
  );
}

export interface WritePaneProps {
  mode: WriteMode;
  path: string;
  source: string;
  saved: string;
  diagnostics: Diagnostic[];
  assist: AssistContext;
  notes?: ReadNotes;
  /** 원고 편집기에 끼우는 것(메모 표시·AI 후보) */
  editorExtra?: Extension;
  jump?: { line: number; nonce: number };
  onChange: (v: string) => void;
  onSave: () => void;
  onRename?: (title: string) => void;
  onOpenNode?: (title: string) => void;
  onAddNote?: (line: number) => void;
  /** 이 노드로 넘어오는 곳(노드 지우기 경고) */
  incoming?: (title: string) => { from: string; line: number }[];
}

export function WritePane(p: WritePaneProps) {
  const [sideOpen, setSideOpen] = usePersistent('ss.blocks.side', true);
  const [sideW, setSideW] = usePersistent('ss.blocks.sideW', 440);
  const [textEdit, setTextEdit] = usePersistent('ss.blocks.textEdit', false);
  const [sel, setSel] = useState<{ from: number; to: number }>();
  const [target, setTarget] = useState<{ line: number; nonce: number; focus: boolean }>();
  const [lastJump, setLastJump] = useState<number>();
  // 빠르게 찾기·흐름도·읽기에서 온 줄 → 블록 고르기
  if (p.jump && p.jump.nonce !== lastJump) {
    setLastJump(p.jump.nonce);
    setTarget({ line: p.jump.line, nonce: p.jump.nonce, focus: true });
  }
  const onCursorLine = useCallback((line: number) => setTarget({ line, nonce: Date.now(), focus: false }), []);

  if (p.mode === '글만') {
    return (
      <Editor docKey={p.path} value={p.source} kind="yarn" diagnostics={p.diagnostics} onChange={p.onChange} onSave={p.onSave}
        jump={p.jump} extra={p.editorExtra} assist={p.assist} />
    );
  }
  const side = p.mode === '나란히';
  return (
    <div className="bk-split">
      <BlockEditor path={p.path} source={p.source} saved={p.saved} assist={p.assist} diagnostics={p.diagnostics} notes={p.notes}
        onChange={p.onChange} onSave={p.onSave} onSelect={setSel} target={target}
        onRename={p.onRename} onOpenNode={p.onOpenNode} onAddNote={p.onAddNote} incoming={p.incoming} />
      {side && (sideOpen
        ? <>
            <PaneResizer width={sideW} onResize={setSideW} />
            <aside className="bk-side" style={{ width: sideW }} aria-label="Yarn 원고">
              <div className="bk-side-head">
                <span className="bk-side-title">Yarn 원고</span>
                <span className="bk-side-hint">{textEdit ? '글을 고치면 왼쪽 블록이 다시 그려집니다' : '블록으로 쓴 것이 이렇게 저장됩니다'}</span>
                <span className="grow" />
                <button type="button" role="switch" aria-checked={textEdit} className={`bk-switch ${textEdit ? 'on' : ''}`} onClick={() => setTextEdit(!textEdit)}
                  title={textEdit ? '글로 고치기 끄기(읽기 전용)' : '글로 고치기 켜기: 여기서 Yarn 글을 직접 고칩니다'}>
                  <span className="bk-switch-track" aria-hidden="true"><span className="bk-switch-knob" /></span>글로 고치기
                </button>
                <button type="button" className="icon-btn tiny" onClick={() => setSideOpen(false)} title="원고 접기" aria-label="원고 접기">
                  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                </button>
              </div>
              <div className={`bk-side-body ${textEdit ? 'editable' : 'readonly'}`}>
                <Editor docKey={p.path} value={p.source} kind="yarn" diagnostics={p.diagnostics} onChange={p.onChange} onSave={p.onSave}
                  extra={p.editorExtra} assist={p.assist} readOnly={!textEdit} highlight={sel} onCursorLine={onCursorLine}
                  reportsCursor={false} toolbar={textEdit} />
              </div>
            </aside>
          </>
        : <button type="button" className="bk-side-tab" onClick={() => setSideOpen(true)} title="Yarn 원고 펴기" aria-label="Yarn 원고 펴기">
            <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
            <span>원고</span>
          </button>)}
    </div>
  );
}

function PaneResizer({ width, onResize }: { width: number; onResize: (w: number) => void }) {
  return (
    <div className="resizer bk-resizer" role="separator" aria-orientation="vertical" aria-label="원고 너비" title="끌어서 너비 바꾸기 · 두 번 눌러 처음 너비로"
      onDoubleClick={() => onResize(440)}
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        el.classList.add('dragging');
        const move = (ev: PointerEvent) => onResize(Math.round(Math.min(900, Math.max(260, width - (ev.clientX - startX)))));
        const up = () => { el.classList.remove('dragging'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
      }} />
  );
}
