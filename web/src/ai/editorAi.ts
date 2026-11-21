// 쓰기 화면(CodeMirror): 후보가 와 있는 줄 끝에 작은 '후보' 표시. 누르면 메모 탭의 그 카드로 간다.
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { RangeSetBuilder, type Extension } from '@codemirror/state';

export interface AiLineMark { line: number; noteId: string; count: number }

class AiWidget extends WidgetType {
  constructor(readonly m: AiLineMark, readonly onOpen: (id: string) => void) { super(); }
  eq(o: AiWidget) { return o.m.noteId === this.m.noteId && o.m.count === this.m.count; }
  toDOM() {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'cm-ai-chip';
    el.textContent = this.m.count ? `후보 ${this.m.count}` : 'AI 답';
    el.title = '메모 탭에서 후보 보기';
    el.setAttribute('aria-label', `이 줄의 AI 후보 ${this.m.count}개 보기`);
    el.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); this.onOpen(this.m.noteId); });
    return el;
  }
  ignoreEvent() { return true; }
}

export function aiEditorExtension(marks: AiLineMark[], onOpen: (id: string) => void): Extension {
  if (!marks.length) return [];
  return EditorView.decorations.of((v) => {
    const b = new RangeSetBuilder<Decoration>();
    for (const m of [...marks].sort((a, c) => a.line - c.line)) {
      if (m.line < 1 || m.line > v.state.doc.lines) continue;
      const ln = v.state.doc.line(m.line);
      b.add(ln.to, ln.to, Decoration.widget({ widget: new AiWidget(m, onOpen), side: 1 }));
    }
    return b.finish();
  });
}
