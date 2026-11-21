// 커서가 오류·경고가 있는 줄에 오면 그 줄 바로 위에 설명과 고치기 단추를 보여 준다.
// 글을 치는 동안에는 숨기고, 점검이 다시 돌아 결과가 오거나 커서를 옮기면 다시 보인다. Esc 로 닫는다.
import { forEachDiagnostic, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import { keymap, showTooltip, type Tooltip } from '@codemirror/view';

const dismiss = StateEffect.define<null>();

const LABEL = { error: '오류', warning: '경고', info: '참고', hint: '참고' } as const;

function lineDiagnostics(state: EditorState) {
  const line = state.doc.lineAt(state.selection.main.head);
  const found: { d: CmDiagnostic; from: number; to: number }[] = [];
  forEachDiagnostic(state, (d, from, to) => {
    if (from <= line.to && to >= line.from && (from >= line.from || to > line.from)) found.push({ d, from, to });
  });
  return { line, found };
}

function makeTooltip(state: EditorState): Tooltip | null {
  if (!state.selection.main.empty) return null;
  const { line, found } = lineDiagnostics(state);
  if (!found.length) return null;
  return {
    pos: line.from,
    above: true,
    strictSide: false,
    arrow: false,
    create: (view) => {
      const dom = document.createElement('div');
      dom.className = 'assist-linehelp';
      for (const { d, from, to } of found) {
        const row = document.createElement('div');
        row.className = `assist-linehelp-row ${d.severity}`;
        const tag = document.createElement('span');
        tag.className = 'assist-linehelp-tag';
        tag.textContent = LABEL[d.severity];
        const msg = document.createElement('span');
        msg.className = 'assist-linehelp-msg';
        msg.textContent = d.message;
        row.append(tag, msg);
        if (d.actions?.length) {
          const acts = document.createElement('span');
          acts.className = 'assist-linehelp-actions';
          for (const a of d.actions) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = a.name;
            b.title = '눌러서 이렇게 고치기';
            // 편집기 포커스를 잃지 않게 mousedown 에서 처리
            b.addEventListener('mousedown', (e) => {
              e.preventDefault();
              a.apply(view, from, to);
              view.focus();
            });
            acts.append(b);
          }
          row.append(acts);
        }
        dom.append(row);
      }
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'assist-linehelp-close';
      close.textContent = '×';
      close.title = '닫기 (Esc)';
      close.addEventListener('mousedown', (e) => { e.preventDefault(); view.dispatch({ effects: dismiss.of(null) }); });
      dom.append(close);
      return { dom };
    },
  };
}

interface HelpState { tip: Tooltip | null; line: number; typing: boolean; dismissed: boolean }

const lineHelpField = StateField.define<HelpState>({
  create: () => ({ tip: null, line: 0, typing: false, dismissed: false }),
  update(v, tr) {
    const line = tr.state.doc.lineAt(tr.state.selection.main.head).number;
    if (tr.effects.some((e) => e.is(dismiss))) return { tip: null, line, typing: v.typing, dismissed: true };
    // 치는 중에는 숨긴다(커서를 옮기면 다시 보인다)
    if (tr.docChanged) return { tip: null, line, typing: true, dismissed: v.dismissed && v.line === line };
    if (tr.selection) {
      const dismissed = v.dismissed && v.line === line;
      return { tip: dismissed ? null : makeTooltip(tr.state), line, typing: false, dismissed };
    }
    // 점검 결과가 새로 온 경우: 치는 중이 아니고 닫지 않았을 때만
    if (tr.effects.length && !v.typing && !v.dismissed) return { ...v, tip: makeTooltip(tr.state) };
    return v;
  },
  provide: (f) => showTooltip.compute([f], (s) => s.field(f).tip),
});

export const lineHelp = [
  lineHelpField,
  keymap.of([{
    key: 'Escape',
    run: (view) => {
      if (!view.state.field(lineHelpField).tip) return false;
      view.dispatch({ effects: dismiss.of(null) });
      return true;
    },
  }]),
];
