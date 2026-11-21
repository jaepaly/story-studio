// "Yarn 문법 도움말": 대사를 쓸 때 실제로 쓰는 것만 짧게.
import type { ReactNode } from 'react';

const ROWS: [string, ReactNode, string][] = [
  ['노드(장면)', <>title: 여는_장면<br />---<br />…본문…<br />===</>, '이름에는 띄어쓰기를 쓰지 않고(_ 로 대신) 숫자로 시작하지 않습니다.'],
  ['대사', <>파이몬: 어머, 왔네요.</>, '콜론 앞이 말하는 사람. 콜론이 없으면 지문입니다.'],
  ['선택지', <>-&gt; 따라간다<br />{'    '}파이몬: 좋아요.<br />-&gt; 거절한다</>, '-> 다음 줄을 4칸 들여 쓰면 그 선택지를 고른 뒤 이어지는 대사입니다.'],
  ['넘어가기', <>&lt;&lt;jump 판72&gt;&gt;</>, '그 노드로 이어집니다. 다녀오기(끝나면 돌아옴)는 <<detour 노드>>.'],
  ['변수', <>&lt;&lt;declare $호감도 = 0&gt;&gt;<br />&lt;&lt;set $호감도 = $호감도 + 1&gt;&gt;</>, '대사 속에서 값 보이기: {$호감도}'],
  ['조건', <>&lt;&lt;if $호감도 &gt;= 3&gt;&gt;<br />{'    '}…<br />&lt;&lt;else&gt;&gt;<br />{'    '}…<br />&lt;&lt;endif&gt;&gt;</>, '선택지 끝에 <<if 조건>> 을 붙이면 조건이 맞을 때만 그 선택지가 보입니다.'],
  ['처음 한 번만', <>&lt;&lt;once&gt;&gt; … &lt;&lt;endonce&gt;&gt;</>, '두 번째로 올 때는 건너뜁니다.'],
  ['명령', <>&lt;&lt;wait 1&gt;&gt;  &lt;&lt;stop&gt;&gt;</>, '연출·전투 같은 게임 명령은 story-studio.json 의 "명령" 에 적어 둔 것만 씁니다.'],
  ['태그', <>파이몬: 안녕. #line:a01</>, '줄 끝 # 는 태그(번역·음성용 표시)로 읽힙니다.'],
  ['글자 그대로', <>{'\\#  \\[ \\]  \\{ \\}  \\:'}</>, '대사 안에서 # [ ] { } 를 글자로 보이려면 앞에 \\ 를 붙입니다. 화자가 아닌 콜론은 \\: . // 뒤는 주석입니다.'],
];

export function HelpPopover({ onClose }: { onClose: () => void }) {
  return (
    <div className="assist-pop assist-help" role="dialog" aria-label="Yarn 문법 도움말"
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="assist-help-head">
        <span className="assist-pop-title">Yarn 문법 도움말</span>
        <button type="button" className="icon-btn tiny" onClick={onClose} title="닫기" autoFocus>×</button>
      </div>
      <dl className="assist-help-list">
        {ROWS.map(([name, code, note]) => (
          <div key={name} className="assist-help-row">
            <dt>{name}</dt>
            <dd><code className="assist-help-code">{code}</code><span>{note}</span></dd>
          </div>
        ))}
      </dl>
      <div className="assist-help-foot">
        자동 완성 목록이 뜨면 <kbd>Tab</kbd> 으로 넣습니다. <kbd>↑</kbd><kbd>↓</kbd> 로 고른 뒤 <kbd>Enter</kbd> 도 됩니다.
        목록은 <kbd>Ctrl</kbd>+<kbd>Space</kbd> 로 직접 열 수 있고, 틀 안 빈칸은 <kbd>Tab</kbd> 으로 옮겨 다닙니다.
        밑줄 친 줄에 커서를 두면 무엇이 문제인지와 고치는 단추가 뜹니다.
      </div>
    </div>
  );
}
