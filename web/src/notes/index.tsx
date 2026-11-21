// App 에 줄 메모를 끼우는 곳. App 은 이 훅 하나와 NotesPanel·RightTabs 만 쓴다.
import { useCallback, useMemo, useRef } from 'react';
import { useNotes, type LineMark } from './useNotes';
import { noteExtensions } from './editorNotes';
import type { ReadNotes } from './ReadNoteButton';
import { NoteIcon } from './ReadNoteButton';
import { useCursor } from '../prefs';
import '../notes.css';

export { NotesPanel } from './NotesPanel';

interface Options {
  root: string;
  buffers: Record<string, { content: string }>;
  current?: string;
  main: string;
  notify: (n: { kind: 'error' | 'ok'; text: string }) => void;
  open: (path: string, line?: number, view?: any) => Promise<void> | void;
  /** 오른쪽 패널을 펴고 메모 탭으로 */
  showPanel: () => void;
}

export function useNotesUi({ root, buffers, current, main, notify, open, showPanel }: Options) {
  const state = useNotes(root, buffers, notify);
  const marks = state.marksFor(current);
  const marksKey = marks.map((m) => `${m.line}:${m.status}:${m.ids.join(',')}`).join('|');

  // 편집기 확장은 표시가 바뀔 때만 다시 만든다(함수는 ref 로)
  const cb = useRef({ addAt: (_l: number) => {}, openId: (_id: string) => {} });
  cb.current.addAt = (line: number) => {
    const b = current ? buffers[current] : undefined;
    if (!current || !b) return;
    state.startNote(current, line, b.content);
    showPanel();
  };
  cb.current.openId = (id: string) => { state.setFocusId(id); showPanel(); };

  const editorExtra = useMemo(() => noteExtensions(marks, (l) => cb.current.addAt(l), (id) => cb.current.openId(id)),
    [marksKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const readNotes: ReadNotes = useMemo(() => ({
    marks: new Map<number, LineMark>(marks.map((m) => [m.line, m])),
    onAdd: (l) => cb.current.addAt(l),
    onOpen: (id) => cb.current.openId(id),
  }), [marksKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 메모의 줄로 가기. 읽기 화면이면 읽기 화면에서 그 줄을 보인다 */
  const jump = useCallback(async (file: string, line: number) => {
    if (main === '읽기' && file.endsWith('.yarn')) {
      await open(file, undefined, '읽기');
      setTimeout(() => {
        const el = document.querySelector(`.read .r-note[data-line="${line}"]`)?.closest('.r-row, .r-opt-line');
        if (!el) return;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add('note-flash');
        setTimeout(() => el.classList.remove('note-flash'), 1400);
      }, 60);
    } else {
      await open(file, line, '쓰기');
    }
  }, [main, open]);

  return { state, editorExtra, readNotes, jump, addAt: (l: number) => cb.current.addAt(l) };
}

/** 오른쪽 패널 위 '점검 | 메모' 고르기 */
export function RightTabs({ value, onChange, openCount }: { value: '점검' | '메모'; onChange: (v: '점검' | '메모') => void; openCount: number }) {
  return (
    <div className="right-tabs" role="tablist">
      <button role="tab" className={value === '점검' ? 'on' : ''} onClick={() => onChange('점검')}>점검</button>
      <button role="tab" className={value === '메모' ? 'on' : ''} onClick={() => onChange('메모')} title="줄 메모(수정 요청)">
        메모{openCount > 0 && <span className="seg-count note-open">{openCount}</span>}
      </button>
    </div>
  );
}

/** 쓰기 화면 위쪽 막대: 커서가 있는 줄에 메모 (Alt+M). 커서가 움직여도 이 단추만 다시 그린다 */
export function NoteHereButton({ onAdd }: { onAdd: (line: number) => void }) {
  const cursor = useCursor();
  return (
    <button className="ghost small" disabled={!cursor} onClick={() => cursor && onAdd(cursor.line)}
      title={`커서가 있는 줄(${cursor?.line ?? '-'})에 메모(수정 요청) 남기기 (Alt+M)`}>
      <NoteIcon />메모
    </button>
  );
}
