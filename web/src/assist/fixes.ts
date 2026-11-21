// 자주 걸리는 점검에 붙이는 '한 번에 고치기'.
import type { Action } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import type { Diagnostic } from '../../../src/yarn/ast';
import { similarNames } from '../../../src/rename';
import type { AssistContext } from './context';
import { appendNode } from './snippets';

/** 줄에서 막지 않은(\ 없는) 글자 위치들. {…} 표현식 안과 << >> 명령 안은 뺀다. */
function plainPositions(text: string, ch: string): number[] {
  const out: number[] = [];
  let depth = 0;
  let cmd = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (!cmd && c === '<' && text[i + 1] === '<') { cmd = true; i++; continue; }
    if (cmd) { if (c === '>' && text[i + 1] === '>') { cmd = false; i++; } continue; }
    if (c === '{') { depth++; continue; }
    if (c === '}') { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && c === ch) out.push(i);
  }
  return out;
}

/** 줄 안 여러 자리에 \ 를 끼워 넣는다 */
function escapeAt(view: EditorView, lineFrom: number, positions: number[]) {
  if (!positions.length) return;
  view.dispatch({ changes: positions.map((p) => ({ from: lineFrom + p, insert: '\\' })), userEvent: 'input' });
}

function lineOf(view: EditorView, from: number) {
  return view.state.doc.lineAt(Math.min(from, view.state.doc.length));
}

/** 점검 하나에 맞는 고치기 단추들 */
export function quickFixes(d: Diagnostic, getCtx: () => AssistContext): Action[] {
  const m = d.message;

  // 정해 두지 않은 태그 #X → 그 # 만 막는다
  if (d.code === 'tag') {
    const tag = /#(\S+) 입니다/u.exec(m)?.[1];
    return [{
      name: '# 를 글자로(\\#)',
      apply: (view, from) => {
        const line = lineOf(view, from);
        const ps = plainPositions(line.text, '#').filter((p) => !tag || line.text.startsWith(tag, p + 1));
        escapeAt(view, line.from, ps.slice(0, 1));
      },
    }];
  }

  // 대사 안 # (줄 머리, 태그 뒤에 대사, # 뒤 이름 없음)
  if (d.code === 'syntax' && m.includes('\\#')) {
    return [{
      name: '# 를 글자로(\\#)',
      apply: (view, from) => {
        const line = lineOf(view, from);
        const indent = /^\s*/u.exec(line.text)![0].length;
        const ps = plainPositions(line.text, '#');
        // 줄 머리 # 이거나, 그 뒤로 대사가 이어지는 첫 # 하나
        const p = ps.find((x) => x === indent) ?? ps[0];
        if (p !== undefined) escapeAt(view, line.from, [p]);
      },
    }];
  }

  // 대사 안 { 가 닫히지 않음
  if (d.code === 'syntax' && m.includes('\\{')) {
    return [{
      name: '{ 를 글자로(\\{)',
      apply: (view, from) => {
        const line = lineOf(view, from);
        const k = line.text.search(/(?<!\\)\{/u);
        if (k >= 0) escapeAt(view, line.from, [k]);
      },
    }];
  }

  // [ ] 마크업
  if (d.code === 'markup') {
    return [{
      name: '[ ] 를 글자로(\\[ \\])',
      apply: (view, from) => {
        const line = lineOf(view, from);
        escapeAt(view, line.from, [...plainPositions(line.text, '['), ...plainPositions(line.text, ']')].sort((a, b) => a - b));
      },
    }];
  }

  // 카드 없는 화자: 비슷한 카드 이름으로, 또는 콜론을 글자로
  if (d.code === 'speaker') {
    const who = /화자 "([^"]+)"/u.exec(m)?.[1];
    if (!who) return [];
    const cards = getCtx().speakers.filter((s) => s.card).map((s) => s.name);
    const acts: Action[] = similarNames(who, cards, 2).map((name) => ({
      name: `"${name}" 로`,
      apply: (view, from) => {
        const line = lineOf(view, from);
        const k = line.text.indexOf(who);
        if (k >= 0) view.dispatch({ changes: { from: line.from + k, to: line.from + k + who.length, insert: name }, userEvent: 'input' });
      },
    }));
    acts.push({
      name: '화자 아님(\\:)',
      apply: (view, from) => {
        const line = lineOf(view, from);
        const k = plainPositions(line.text, ':')[0];
        if (k !== undefined) escapeAt(view, line.from, [k]);
      },
    });
    return acts;
  }

  // 없는 노드로 넘어감: 노드 만들기, 비슷한 노드로 바꾸기
  if (d.code === 'jump') {
    const target = /없는 노드 "([^"]+)"/u.exec(m)?.[1];
    if (!target) return [];
    const acts: Action[] = [{
      name: '노드 만들기',
      apply: (view) => { appendNode(view, target); },
    }];
    for (const name of similarNames(target, getCtx().nodes, 3)) {
      acts.push({
        name: `"${name}" 로`,
        apply: (view, from) => {
          const line = lineOf(view, from);
          const re = new RegExp(`(<<\\s*(?:jump|detour)\\s+)${target.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?=\\s*>>)`, 'u');
          const mm = re.exec(line.text);
          if (mm) {
            const at = line.from + mm.index + mm[1]!.length;
            view.dispatch({ changes: { from: at, to: at + target.length, insert: name }, userEvent: 'input' });
          }
        },
      });
    }
    return acts;
  }

  return [];
}
