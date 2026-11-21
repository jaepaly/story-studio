// 편집기 위 삽입 단추 줄. 문법을 외우지 않아도 단추로 틀을 넣는다.
import { useEffect, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { checkNodeTitle } from '../../../src/rename';
import { ID_RE } from '../../../src/yarn/parse';
import { BUILTIN_COMMANDS, type AssistContext } from './context';
import { Picker } from './Picker';
import { escapeTemplate, insertBlock, insertCondition, insertNode } from './snippets';
import { HelpPopover } from './Help';

type Open = 'node' | 'line' | 'jump' | 'command' | 'set' | 'help';

interface ButtonDef { id: Open | 'options' | 'if'; label: string; tip: string; glyph: string }

const BUTTONS: ButtonDef[] = [
  { id: 'node', glyph: '▤', label: '새 노드', tip: '새 장면(노드)을 만듭니다. 이름을 적으면 title · --- · === 틀을 넣고 커서를 본문에 둡니다. 노드 안에서 누르면 그 노드 바로 다음에 넣습니다.' },
  { id: 'line', glyph: '“', label: '대사 줄', tip: '누가 말하는지 고르면 "이름: " 으로 시작하는 대사 줄을 넣습니다. 지금 줄에 글이 있으면 그 아래 줄에 넣습니다.' },
  { id: 'options', glyph: '⑂', label: '선택지', tip: '플레이어가 고르는 선택지 두 개(->)와, 고른 뒤 이어질 대사 자리를 넣습니다. Tab 을 누르면 다음 칸으로 갑니다.' },
  { id: 'if', glyph: '?', label: '조건', tip: '조건이 맞을 때만 보이는 대사 묶음(<<if>> … <<else>> … <<endif>>)을 넣습니다. 줄을 골라 두고 누르면 그 줄들을 감쌉니다.' },
  { id: 'jump', glyph: '↪', label: '다른 노드로', tip: '고른 노드로 넘어가는 줄(<<jump 노드>>)을 넣습니다. 이 줄을 만나면 대화가 그 노드로 이어집니다.' },
  { id: 'command', glyph: '⚙', label: '명령', tip: '게임에 만들어 둔 연출·전투 같은 명령(<<명령>>)을 골라 넣습니다. 목록은 story-studio.json 의 "명령" 입니다.' },
  { id: 'set', glyph: '=', label: '변수 값', tip: '변수에 값을 넣는 줄(<<set $변수 = 값>>)을 넣습니다. 호감도를 올리거나 고른 것을 기억할 때 씁니다.' },
];

export function AssistToolbar({ getView, ctx }: { getView: () => EditorView | undefined; ctx: AssistContext }) {
  const [open, setOpen] = useState<Open>();
  const box = useRef<HTMLDivElement>(null);

  // 바깥을 누르면 닫는다
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(undefined); };
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);

  const withView = (fn: (v: EditorView) => void) => {
    const v = getView();
    setOpen(undefined);
    if (v) fn(v);
  };
  const close = () => { setOpen(undefined); getView()?.focus(); };

  const click = (id: ButtonDef['id']) => {
    if (id === 'options') return withView((v) => insertBlock(v, '-> ${선택지 1}\n\t${이어질 대사}\n-> ${선택지 2}\n\t${}'));
    if (id === 'if') return withView(insertCondition);
    setOpen((o) => (o === id ? undefined : id));
  };

  const commands = [
    ...ctx.commands.filter((c) => !(BUILTIN_COMMANDS as readonly string[]).includes(c)).map((c) => ({ value: c, detail: '게임 명령' })),
    { value: 'wait', detail: '기본 · 몇 초 쉬기' },
    { value: 'stop', detail: '기본 · 대화 끝내기' },
  ];

  return (
    <div className="assist-bar" ref={box} role="toolbar" aria-label="넣기">
      {BUTTONS.map((b) => (
        <span key={b.id} className="assist-slot">
          <button type="button" className={`assist-btn ${open === b.id ? 'on' : ''}`} data-tip={b.tip} aria-label={`${b.label}: ${b.tip}`}
            onMouseDown={(e) => { if (b.id === 'options' || b.id === 'if') e.preventDefault(); }}
            onClick={() => click(b.id)}>
            <span className="assist-glyph" aria-hidden="true">{b.glyph}</span>{b.label}
          </button>

          {open === 'node' && b.id === 'node' && (
            <Picker title="새 노드" placeholder="노드 이름 (예: 판72_승리)" items={[]}
              hint="띄어쓰기 대신 _ 를 쓰고, 숫자로 시작하지 않습니다."
              empty="이름을 적고 Enter 를 누르세요."
              allowNew={{ label: (v) => `"${v}" 노드 만들기`, validate: (v) => checkNodeTitle(v, ctx.nodes) }}
              onPick={(title) => withView((v) => insertNode(v, title))} onClose={close} />
          )}
          {open === 'line' && b.id === 'line' && (
            <Picker title="누가 말하나요?" placeholder="이름으로 찾기 · 새 이름 적기"
              items={ctx.speakers.map((s) => ({ value: s.name, detail: s.card ? (s.desc || '인물 카드') : '카드 없음 · 대사에 나옴' }))}
              allowNew={{ label: (v) => `"${v}" 로 쓰기 (카드 없음)`, validate: (v) => (/[:#{}<>[\]\\]/u.test(v) ? ': # { } < > [ ] \\ 는 이름에 쓸 수 없습니다.' : undefined) }}
              onPick={(name) => withView((v) => insertBlock(v, `${escapeTemplate(name)}: \${}`))} onClose={close} />
          )}
          {open === 'jump' && b.id === 'jump' && (
            <Picker title="어느 노드로 넘어갈까요?" placeholder="노드 이름으로 찾기"
              items={ctx.nodes.map((n) => ({ value: n }))}
              allowNew={{ label: (v) => `"${v}" 로 (아직 없는 노드)`, validate: (v) => checkNodeTitle(v) }}
              onPick={(n) => withView((v) => insertBlock(v, `<<jump ${n}>>\${}`))} onClose={close} />
          )}
          {open === 'command' && b.id === 'command' && (
            <Picker title="명령 고르기" placeholder="명령 이름으로 찾기" items={commands}
              hint={ctx.commands.length ? undefined : 'story-studio.json 의 "명령" 에 게임 명령을 적어 두면 여기에 나옵니다.'}
              onPick={(c) => withView((v) => insertBlock(v, c === 'stop' ? '<<stop>>${}' : c === 'wait' ? '<<wait ${1}>>' : `<<${c} \${}>>`))} onClose={close} />
          )}
          {open === 'set' && b.id === 'set' && (
            <Picker title="어느 변수에 값을 넣을까요?" placeholder="$변수 이름으로 찾기 · 새 이름 적기"
              items={ctx.variables.map((n) => ({ value: n }))}
              allowNew={{
                label: (v) => `새 변수 ${v.startsWith('$') ? v : '$' + v}`,
                validate: (v) => (ID_RE.test(v.replace(/^\$/u, '')) ? undefined : '변수 이름은 띄어쓰기·기호 없이 글자·숫자·_ 로 씁니다 (예: $호감도).'),
              }}
              onPick={(name) => withView((v) => insertBlock(v, `<<set ${name.startsWith('$') ? name : '$' + name} = \${값}>>`))} onClose={close} />
          )}
        </span>
      ))}
      <span className="grow" />
      <span className="assist-slot">
        <button type="button" className={`assist-btn help ${open === 'help' ? 'on' : ''}`} onClick={() => setOpen((o) => (o === 'help' ? undefined : 'help'))}
          data-tip="자주 쓰는 Yarn 문법을 짧게 모아 봤습니다." aria-label="Yarn 문법 도움말">
          <span className="assist-glyph" aria-hidden="true">?</span>문법 도움말
        </button>
        {open === 'help' && <HelpPopover onClose={close} />}
      </span>
    </div>
  );
}
