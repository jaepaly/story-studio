// 쓰기 화면(CodeMirror)의 메모 표시: 줄 번호 옆 표시, 메모가 붙은 줄 바탕색, Alt+M 으로 이 줄에 메모.
import { Decoration, EditorView, GutterMarker, gutter, keymap } from '@codemirror/view';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import type { LineMark } from './useNotes';

class NoteMarker extends GutterMarker {
  constructor(readonly mark: LineMark) { super(); }
  eq(o: NoteMarker) { return o.mark.status === this.mark.status && o.mark.ids.join() === this.mark.ids.join(); }
  toDOM() {
    const el = document.createElement('span');
    el.className = `cm-note-dot ${this.mark.status === '열림' ? 'open' : 'done'}`;
    el.title = `메모 ${this.mark.ids.length}개 (${this.mark.status}) · 눌러서 보기`;
    if (this.mark.ids.length > 1) el.textContent = String(this.mark.ids.length);
    return el;
  }
}

export function noteExtensions(marks: LineMark[], onAdd: (line: number) => void, onOpen: (id: string) => void): Extension {
  const byLine = new Map(marks.map((m) => [m.line, m]));
  const valid = (v: EditorView) => marks.filter((m) => m.line >= 1 && m.line <= v.state.doc.lines);
  return [
    gutter({
      class: 'cm-note-gutter',
      markers: (v) => {
        const b = new RangeSetBuilder<GutterMarker>();
        for (const m of valid(v)) { const ln = v.state.doc.line(m.line); b.add(ln.from, ln.from, new NoteMarker(m)); }
        return b.finish();
      },
      domEventHandlers: {
        mousedown: (v, block) => {
          const m = byLine.get(v.state.doc.lineAt(block.from).number);
          if (!m) return false;
          onOpen(m.ids[0]!);
          return true;
        },
      },
    }),
    EditorView.decorations.of((v) => {
      const b = new RangeSetBuilder<Decoration>();
      for (const m of valid(v)) {
        const ln = v.state.doc.line(m.line);
        b.add(ln.from, ln.from, Decoration.line({ class: m.status === '열림' ? 'cm-note-line open' : 'cm-note-line done' }));
      }
      return b.finish();
    }),
    keymap.of([{
      key: 'Alt-m',
      preventDefault: true,
      run: (v) => { onAdd(v.state.doc.lineAt(v.state.selection.main.head).number); return true; },
    }]),
  ];
}
