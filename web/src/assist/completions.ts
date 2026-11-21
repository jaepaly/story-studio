// .yarn 자동 완성: 줄 머리 화자, <<jump/detour 뒤 노드, << 뒤 명령, $ 뒤 변수, # 뒤 태그.
import {
  autocompletion, acceptCompletion, completionStatus, moveCompletionSelection, selectedCompletion, snippet, startCompletion,
  type Completion, type CompletionContext, type CompletionResult,
} from '@codemirror/autocomplete';
import { Prec, type EditorState, type Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { BUILTIN_COMMANDS, type AssistContext } from './context';

/** 이 줄이 노드 본문(--- 와 === 사이)에 있는지. 위로 올라가며 가장 가까운 --- / === 를 찾는다. */
export function inBody(doc: Text, lineNo: number): boolean {
  for (let n = lineNo - 1; n >= 1; n--) {
    const t = doc.line(n).text.trim();
    if (t === '---') return true;
    if (t === '===') return false;
  }
  return false;
}

/** 커서가 든 노드 본문의 범위(줄 번호). 본문 밖이면 undefined */
export function bodyRange(doc: Text, lineNo: number): { start: number; end: number } | undefined {
  if (!inBody(doc, lineNo) && doc.line(lineNo).text.trim() !== '===') return undefined;
  let start = lineNo;
  while (start > 1 && doc.line(start - 1).text.trim() !== '---') start--;
  let end = lineNo;
  while (end <= doc.lines && doc.line(end).text.trim() !== '===') end++;
  return { start, end: Math.min(end, doc.lines) };
}

const ID_CHARS = /[\p{L}\p{N}_]*/u.source;

/** 명령 뒤에 >> 가 이미 있으면 다시 붙이지 않는다 */
function closeFor(state: EditorState, pos: number) {
  return /^\s*>>/u.test(state.sliceDoc(pos, pos + 20)) ? '' : '>>';
}

function insert(text: string, cursorBack = 0, reopen = false) {
  return (view: EditorView, _c: Completion, from: number, to: number) => {
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length - cursorBack },
      userEvent: 'input.complete',
    });
    if (reopen) startCompletion(view);
  };
}

/** 명령 자리 (<< 뒤) */
function commandOptions(ctx: AssistContext, state: EditorState, pos: number, cmdStart: number): Completion[] {
  const close = closeFor(state, pos);
  /** 블록 명령은 << 부터 (이미 있으면 >> 까지) 지우고 묶음 전체를 넣는다 */
  const blockEnd = (to: number) => (close ? to : to + (/^\s*>>/u.exec(state.sliceDoc(to, to + 20))?.[0].length ?? 0));
  const wrap = (body: string) => body + close;
  const out: Completion[] = [
    { label: 'if', detail: '조건 묶음', info: '조건이 맞을 때만 아래 줄을 보여 줍니다. <<else>> 와 <<endif>> 까지 한 번에 넣습니다.', type: 'keyword', boost: 3,
      apply: (view, c, from, to) => {
        // <<if 를 지우고 조건 묶음 전체를 넣는다
        const start = from - 2;
        const end = close ? to : to + (/^\s*>>/u.exec(state.sliceDoc(to, to + 20))?.[0].length ?? 0);
        snippet('<<if ${조건}>>\n\t${}\n<<else>>\n\t${}\n<<endif>>')(view, c, start, end);
      } },
    { label: 'elseif', detail: '아니면 이 조건', type: 'keyword', apply: insert(wrap('elseif '), close.length, false) },
    { label: 'else', detail: '그 밖의 경우', type: 'keyword', apply: insert(wrap('else')) },
    { label: 'endif', detail: '조건 묶음 끝', type: 'keyword', apply: insert(wrap('endif')) },
    { label: 'jump', detail: '다른 노드로 넘어가기', type: 'keyword', boost: 2, apply: insert(wrap('jump '), close.length, true) },
    { label: 'detour', detail: '다녀오기(끝나면 돌아옴)', type: 'keyword', apply: insert(wrap('detour '), close.length, true) },
    { label: 'set', detail: '변수에 값 넣기', type: 'keyword', boost: 1, apply: insert(wrap('set $'), close.length, true) },
    { label: 'declare', detail: '변수 만들기(처음 값)', type: 'keyword', apply: insert(wrap('declare $'), close.length, true) },
    { label: 'once', detail: '처음 한 번만', type: 'keyword',
      apply: (view, c, from, to) => snippet('<<once>>\n\t${}\n<<endonce>>')(view, c, from - 2, close ? to : to + (/^\s*>>/u.exec(state.sliceDoc(to, to + 20))?.[0].length ?? 0)) },
    { label: 'endonce', detail: '처음 한 번만 끝', type: 'keyword', apply: insert(wrap('endonce')) },
    { label: 'return', detail: '다녀오기에서 돌아가기', type: 'keyword', apply: insert(wrap('return')) },
    { label: 'wait', detail: '기본 명령 · 초만큼 쉬기', type: 'function', apply: insert(wrap('wait 1'), close.length) },
    { label: 'stop', detail: '기본 명령 · 대화 끝내기', type: 'function', apply: insert(wrap('stop')) },
  ];
  for (const name of ctx.commands) {
    if ((BUILTIN_COMMANDS as readonly string[]).includes(name)) continue;
    out.push({ label: name, detail: '게임 명령', type: 'function', boost: 1, apply: insert(wrap(`${name} `), close.length) });
  }
  return out;
}

export function yarnCompletions(getCtx: () => AssistContext) {
  return (cx: CompletionContext): CompletionResult | null => {
    const ctx = getCtx();
    const line = cx.state.doc.lineAt(cx.pos);
    const before = line.text.slice(0, cx.pos - line.from);

    if (!inBody(cx.state.doc, line.number)) {
      // 머리글: title 을 치면 새 노드 틀
      const m = /^\s*(t|ti|tit|titl|title)$/u.exec(before);
      if (m && line.text.trim() === m[1]) {
        return {
          from: cx.pos - m[1]!.length,
          options: [{ label: 'title', detail: '새 노드 틀', type: 'keyword', apply: (view, c, from, to) => snippet('title: ${노드_이름}\n---\n${}\n===')(view, c, from, line.to > to ? line.to : to) }],
        };
      }
      return null;
    }

    // <<jump 이름 / <<detour 이름
    let m = new RegExp(`<<\\s*(?:jump|detour)\\s+(${ID_CHARS})$`, 'u').exec(before);
    if (m) {
      const close = closeFor(cx.state, cx.pos);
      return {
        from: cx.pos - m[1]!.length,
        options: ctx.nodes.map((n) => ({ label: n, type: 'class', detail: '노드', apply: n + close })),
        validFor: new RegExp(`^${ID_CHARS}$`, 'u'),
      };
    }

    // $변수 (명령 안, {…} 안 어디서든)
    m = new RegExp(`\\$(${ID_CHARS})$`, 'u').exec(before);
    if (m && !before.endsWith('\\$' + m[1])) {
      return {
        from: cx.pos - m[1]!.length - 1,
        options: ctx.variables.map((v) => ({ label: v, type: 'variable', detail: '변수' })),
        validFor: new RegExp(`^\\$${ID_CHARS}$`, 'u'),
      };
    }

    // << 명령 이름
    m = new RegExp(`<<\\s*(${ID_CHARS})$`, 'u').exec(before);
    if (m) {
      const cmdStart = line.from + before.lastIndexOf('<<');
      return { from: cx.pos - m[1]!.length, options: commandOptions(ctx, cx.state, cx.pos, cmdStart), validFor: new RegExp(`^${ID_CHARS}$`, 'u') };
    }

    // 대사 끝 #태그 (줄 머리 # 는 태그가 아니라 오류라서 빼고, \# 도 뺀다)
    m = /(?<=\S\s+)#([^\s#$<]*)$/u.exec(before);
    if (m && ctx.tagPrefixes.length) {
      return {
        from: cx.pos - m[1]!.length,
        options: ctx.tagPrefixes.map((p) => ({ label: p, type: 'constant', detail: '태그 머리말' })),
        validFor: /^[^\s#$<]*$/u,
      };
    }

    // 빈 줄에서 선택지 -> 를 막 친 경우
    if (/^\s*->$/u.test(before)) {
      return {
        from: cx.pos - 2,
        options: [{ label: '->', detail: '선택지 두 개 묶음', type: 'keyword',
          apply: (view, c, from, to) => snippet('-> ${선택지 1}\n\t${}\n-> ${선택지 2}\n\t${}')(view, c, from, to) }],
      };
    }
    // 줄 머리 화자 (선택지 -> 뒤도). 콜론을 이미 썼으면 끝
    m = /^(\s*(?:->\s*)?)([^\s:<#{\\/$>=-][^:<#{\\/]*)?$/u.exec(before);
    if (m) {
      const word = m[2] ?? '';
      if (!word && !cx.explicit) return null;
      // 띄어쓰기가 든 이름(예: 9번 왕)일 때만 띄어쓰기 뒤에도 이어 간다
      if (word.includes(' ') && !ctx.speakers.some((s) => s.name.startsWith(word))) return null;
      const options: Completion[] = ctx.speakers.map((s) => ({
        label: s.name, type: s.card ? 'type' : 'text', detail: s.card ? '인물 카드' : '대사에 나옴', info: s.desc || undefined,
        apply: `${s.name}: `,
      }));
      if (!m[1]!.includes('->')) {
        options.push(
          { label: '->', detail: '선택지 묶음', type: 'keyword', boost: -1,
            apply: (view, c, from, to) => snippet('-> ${선택지 1}\n\t${}\n-> ${선택지 2}\n\t${}')(view, c, from, to) },
          { label: '<<if', detail: '조건 묶음', type: 'keyword', boost: -1,
            apply: (view, c, from, to) => snippet('<<if ${조건}>>\n\t${}\n<<else>>\n\t${}\n<<endif>>')(view, c, from, to) },
        );
      }
      return { from: cx.pos - word.length, options, validFor: /^[^\s:<#{\\/$][^:<#{\\/$]*$/u };
    }

    return null;
  };
}

/**
 * 목록이 떠도 Enter 는 줄바꿈 그대로다(대사를 쓰다 우연히 이름이 들어가지 않게).
 * Tab 으로 넣고, ↑↓ 로 고른 뒤에는 Enter 도 된다.
 */
const tabAccept = Prec.highest(keymap.of([{
  key: 'Tab',
  run: (view) => {
    if (completionStatus(view.state) !== 'active') return false;
    if (!selectedCompletion(view.state)) moveCompletionSelection(true)(view);
    return acceptCompletion(view);
  },
}]));

export function completionExtension(getCtx: () => AssistContext) {
  return [
    autocompletion({
      override: [yarnCompletions(getCtx)],
      selectOnOpen: false,
      icons: false,
      closeOnBlur: true,
      tooltipClass: () => 'assist-complete',
    }),
    tabAccept,
    EditorView.contentAttributes.of({ 'aria-autocomplete': 'list' }),
  ];
}
