// 읽기 화면 한 줄 오른쪽 끝: 메모가 있으면 표시, 없으면 마우스를 올렸을 때 '메모' 단추.
// AI 후보가 와 있는 줄은 메모 표시 대신 '후보' 표시(누르면 메모 탭의 그 카드로).
import type { LineMark } from './useNotes';

export interface ReadNotes {
  marks: Map<number, LineMark>;
  onAdd: (line: number) => void;
  onOpen: (id: string) => void;
  /** 줄 → 후보가 와 있는 메모 (ai/) */
  ai?: Map<number, { noteId: string; count: number }>;
}

export function ReadNoteButton({ line, notes }: { line: number; notes?: ReadNotes }) {
  if (!notes) return null;
  const a = notes.ai?.get(line);
  if (a) {
    return (
      <button data-line={line} className="r-note has ai" title={a.count ? `AI 후보 ${a.count}개 · 눌러서 고르기` : 'AI 답 · 눌러서 보기'}
        aria-label={`이 줄의 AI 후보 ${a.count}개 보기`}
        onClick={(e) => { e.stopPropagation(); notes.onOpen(a.noteId); }}>
        <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3.5 13.8 9a2 2 0 0 0 1.2 1.2l5.5 1.8-5.5 1.8a2 2 0 0 0-1.2 1.2L12 20.5 10.2 15A2 2 0 0 0 9 13.8L3.5 12 9 10.2A2 2 0 0 0 10.2 9Z" />
        </svg>{a.count || null}
      </button>
    );
  }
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
