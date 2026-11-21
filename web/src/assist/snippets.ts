// 삽입 단추가 편집기에 글을 넣는 방법. 자리표(${…})는 Tab 으로 다음 칸으로 옮겨 간다.
import { snippet } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { bodyRange, inBody } from './completions';

/** 사용자 글을 자리표 틀 안에 그대로 넣을 수 있게 { } 를 막는다 */
export const escapeTemplate = (s: string) => s.replace(/[{}]/gu, (c) => '\\' + c);

/**
 * 블록 하나를 넣는다. 지금 줄이 비었으면 그 자리에, 글이 있으면 그 아래 새 줄에 넣는다.
 * template 의 \t 는 지금 줄 들여쓰기에서 한 단계 더 들어간다는 뜻.
 */
export function insertBlock(view: EditorView, template: string) {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const indent = /^\s*/u.exec(line.text)![0];
  if (line.text.trim() === '') {
    snippet(template)(view, null, line.from + indent.length, line.to);
  } else {
    snippet('\n' + template)(view, null, line.to, line.to);
  }
  view.focus();
}

/** 고른 줄들을 조건으로 감싼다. 고른 것이 없으면 빈 조건 묶음을 넣는다. */
export function insertCondition(view: EditorView) {
  const { state } = view;
  const sel = state.selection.main;
  if (sel.empty) {
    insertBlock(view, '<<if ${조건}>>\n\t${}\n<<else>>\n\t${}\n<<endif>>');
    return;
  }
  const first = state.doc.lineAt(sel.from);
  // 줄 끝까지만 고르고 다음 줄 맨 앞에서 끝났으면 그 줄은 빼고 본다
  const lastPos = sel.to > sel.from && state.doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to;
  const last = state.doc.lineAt(lastPos);
  const base = /^\s*/u.exec(first.text)![0];
  const body: string[] = [];
  for (let n = first.number; n <= last.number; n++) {
    const t = state.doc.line(n).text;
    if (!t.trim()) { body.push(''); continue; }
    const rest = t.startsWith(base) ? t.slice(base.length) : t.trimStart();
    body.push('\t' + escapeTemplate(rest));
  }
  const tpl = [`${base}<<if \${조건}>>`, ...body, '<<else>>', '\t${}', '<<endif>>'].join('\n');
  snippet(tpl)(view, null, first.from, last.to);
  view.focus();
}

/** 새 노드 틀을 넣는다. 노드 본문 안이면 그 노드가 끝난(===) 다음에 넣는다. 커서는 새 노드 본문으로. */
export function insertNode(view: EditorView, title: string) {
  const { state } = view;
  const doc = state.doc;
  const line = doc.lineAt(state.selection.main.head);
  const range = inBody(doc, line.number) || line.text.trim() === '===' ? bodyRange(doc, line.number) : undefined;
  let at: number;
  if (range) at = doc.line(range.end).to;
  else at = line.text.trim() === '' ? line.from : line.to;
  // 앞 노드와는 빈 줄 하나를 둔다
  const beforeText = doc.sliceString(Math.max(0, at - 2), at);
  const lead = at === 0 || beforeText.endsWith('\n\n') ? '' : beforeText.endsWith('\n') ? '\n' : '\n\n';
  const head = `${lead}title: ${title}\n---\n`;
  const after = doc.sliceString(at, at + 1);
  const insert = head + '\n===' + (after === '' ? '\n' : after === '\n' ? '' : '\n\n');
  view.dispatch({
    changes: { from: at, to: at, insert },
    selection: { anchor: at + head.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  view.focus();
}

/** 파일 끝에 새 노드 틀을 붙인다(없는 노드로 넘어갈 때 고치기). 커서는 옮기지 않는다. */
export function appendNode(view: EditorView, title: string) {
  const doc = view.state.doc;
  const text = doc.toString();
  const lead = text.length === 0 ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
  const insert = `${lead}title: ${title}\n---\n\n===\n`;
  view.dispatch({ changes: { from: doc.length, insert }, userEvent: 'input' });
  return doc.length + lead.length + `title: ${title}\n---\n`.length;
}
