// 읽기 화면 한 줄 오른쪽 끝: 메모가 있으면 표시, 없으면 마우스를 올렸을 때 '메모' 단추.
import type { LineMark } from './useNotes';

export interface ReadNotes {
  marks: Map<number, LineMark>;
  onAdd: (line: number) => void;
  onOpen: (id: string) => void;
}

export function ReadNoteButton({ line, notes }: { line: number; notes?: ReadNotes }) {
  if (!notes) return null;
  const m = notes.marks.get(line);
  if (m) {
    return (
      <button data-line={line} className={`r-note has ${m.status === '열림' ? 'open' : 'done'}`} title={`메모 ${m.ids.length}개 (${m.status}) · 눌러서 보기`}
        onClick={(e) => { e.stopPropagation(); notes.onOpen(m.ids[0]!); }}>
        <NoteIcon />{m.ids.length > 1 ? m.ids.length : null}
      </button>
    );
  }
  return (
    <button data-line={line} className="r-note add" title="이 줄에 메모(수정 요청) 남기기"
      onClick={(e) => { e.stopPropagation(); notes.onAdd(line); }}>
      <NoteIcon />메모
    </button>
  );
}

export function NoteIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4Z" /><path d="M8 8h8M8 12h5" />
    </svg>
  );
}
