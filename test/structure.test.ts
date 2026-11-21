import { describe, expect, it } from 'vitest';
import { parseYarn } from '../src/yarn/parse.js';
import { removeNode,
  appendNode, endJump, findOrders, insertLink, jumpPlace, onlyPositionsChanged, orderAfter, orderEndAfter,
  parsePosition, removeLines, rewriteOrder, setPositions, suggestTitle,
} from '../src/yarn/structure.js';
import { runChecks } from '../src/checks.js';
import type { Project } from '../src/project.js';

const J = (...l: string[]) => l.join('\n');

describe('노드 위치', () => {
  const SRC = J(
    '// 머리 주석',
    'title: 가',
    'tags: 1장 // 꼬리 주석',
    '---',
    '파이몬: 안녕',
    '===',
    '',
    'title: 나',
    'position: 10,20',
    '---',
    '===',
    '',
  );
  it('없으면 title 아래에 넣고, 있으면 그 줄만 고친다', () => {
    const out = setPositions(SRC, { 가: { x: 100.4, y: -30.6 }, 나: { x: 5, y: 6 } });
    expect(out).toBe(J(
      '// 머리 주석',
      'title: 가',
      'position: 100,-31',
      'tags: 1장 // 꼬리 주석',
      '---',
      '파이몬: 안녕',
      '===',
      '',
      'title: 나',
      'position: 5,6',
      '---',
      '===',
      '',
    ));
    const f = parseYarn(out, 'a.yarn');
    expect(f.diagnostics).toEqual([]);
    expect(f.nodes.map((n) => parsePosition(n.headers.find((h) => h.key === 'position')?.value))).toEqual([{ x: 100, y: -31 }, { x: 5, y: 6 }]);
  });
  it('CRLF 를 그대로 둔다', () => {
    const out = setPositions(SRC.replace(/\n/gu, '\r\n'), { 가: { x: 1, y: 2 } });
    expect(out.split('\r\n')[2]).toBe('position: 1,2');
    expect(out.includes('\n') && !out.replace(/\r\n/gu, '').includes('\n')).toBe(true);
  });
  it('위치만 바뀐 것을 알아본다', () => {
    const moved = setPositions(SRC, { 가: { x: 1, y: 2 } });
    expect(onlyPositionsChanged(SRC, moved)).toBe(true);
    expect(onlyPositionsChanged(SRC, moved.replace('안녕', '잘 가'))).toBe(false);
    expect(onlyPositionsChanged(SRC, SRC)).toBe(false);
  });
  it('점검이 position 머리글을 문제 삼지 않는다', () => {
    const text = setPositions(J('title: 여는_장면', '---', '<<jump 판72>>', '===', 'title: 판72', '---', '===', ''), { 여는_장면: { x: 0, y: 0 }, 판72: { x: 0, y: 200 } });
    const file = parseYarn(text, 'a.yarn');
    const project = { root: '', config: { 이름: 't', 대사: ['.'], 시작노드: ['여는_장면'] }, files: [file], characters: [], diagnostics: [] } as unknown as Project;
    expect(runChecks(project)).toEqual([]);
  });
});

describe('새 노드', () => {
  it('제목 모양 맞추기', () => {
    expect(suggestTitle('72 판')).toBe('_72_판');
    expect(suggestTitle(' 여는 장면 ')).toBe('여는_장면');
    expect(suggestTitle('판.72!')).toBe('판_72_');
  });
  it('파일 끝에 붙인다', () => {
    const r = appendNode('title: 가\n---\n===\n', '나', { x: 3, y: 4 });
    expect(r.text).toBe('title: 가\n---\n===\n\ntitle: 나\nposition: 3,4\n---\n\n===\n');
    expect(r.line).toBe(5);
    expect(appendNode('', '가').text).toBe('title: 가\n---\n\n===\n');
    expect(appendNode('title: 가\n---\n===', '나').text).toBe('title: 가\n---\n===\n\ntitle: 나\n---\n\n===\n');
    expect(parseYarn(r.text, 'a').diagnostics).toEqual([]);
  });
  it('쓸 수 없는 제목은 막는다', () => {
    expect(() => appendNode('', '72판')).toThrow();
  });
});

describe('선 잇기', () => {
  const SRC = J(
    'title: 가',
    '---',
    '파이몬: 안녕',
    '// 끝 주석',
    '',
    '===',
    'title: 나',
    '---',
    '파이몬: 하나',
    '<<jump 가>>',
    '===',
    'title: 빈',
    '---',
    '',
    '===',
  );
  it('jump 를 몸통 끝(빈 줄 앞)에 넣는다', () => {
    const r = insertLink(SRC, '가', { kind: 'jump', to: '나' });
    expect(r.text.split('\n').slice(0, 7)).toEqual(['title: 가', '---', '파이몬: 안녕', '// 끝 주석', '<<jump 나>>', '', '===']);
    expect(r.line).toBe(5);
  });
  it('선택지는 글과 안쪽 jump 로 넣고 특수 글자를 막는다', () => {
    const r = insertLink(SRC, '빈', { kind: 'option', to: '가', text: '돌아간다 #1 {좋아}' });
    expect(r.text.split('\n').slice(-4)).toEqual(['---', '-> 돌아간다 \\#1 \\{좋아\\}', '    <<jump 가>>', '===']);
    const f = parseYarn(r.text, 'a');
    expect(f.diagnostics).toEqual([]);
    const opt = f.nodes[2]!.body[0]!;
    expect(opt.kind).toBe('option');
  });
  it('이미 끝에서 넘어가는 노드는 막고, 바꾸기를 고르면 그 줄을 바꾼다', () => {
    const f = parseYarn(SRC, 'a');
    expect(endJump(f.nodes[1]!)?.target).toBe('가');
    expect(endJump(f.nodes[0]!)).toBeUndefined();
    expect(() => insertLink(SRC, '나', { kind: 'jump', to: '빈' })).toThrow('이미 가');
    const r = insertLink(SRC, '나', { kind: 'jump', to: '빈' }, { replaceEnd: true });
    expect(r.text.split('\n').slice(6, 11)).toEqual(['title: 나', '---', '파이몬: 하나', '<<jump 빈>>', '===']);
  });
});

describe('선 지우기', () => {
  const SRC = J(
    'title: 가',
    '---',
    '<<jump 나>>',
    '-> 첫째',
    '    파이몬: 응',
    '    <<jump 다>>',
    '-> 둘째',
    '    <<jump 라>>',
    '<<if $a>>',
    '    <<jump 마>>',
    '<<endif>>',
    '===',
  );
  it('어디 든 jump 인지 알아본다', () => {
    expect(jumpPlace(SRC, '가', 3)).toMatchObject({ kind: 'plain', text: '<<jump 나>>' });
    expect(jumpPlace(SRC, '가', 6)).toMatchObject({ kind: 'option', optionLine: 4, optionEnd: 6, optionText: '첫째', onlyJump: false });
    expect(jumpPlace(SRC, '가', 8)).toMatchObject({ kind: 'option', optionLine: 7, optionEnd: 8, onlyJump: true });
    expect(jumpPlace(SRC, '가', 10)).toMatchObject({ kind: 'conditional', blockLine: 9 });
    expect(jumpPlace(SRC, '가', 5)).toBeUndefined();
  });
  it('jump 줄만, 또는 선택지 통째로 지운다', () => {
    expect(removeLines(SRC, 3)).not.toContain('<<jump 나>>');
    const p = jumpPlace(SRC, '가', 6);
    if (p?.kind !== 'option') throw new Error();
    const out = removeLines(SRC, p.optionLine, p.optionEnd);
    expect(out.split('\n').slice(2, 6)).toEqual(['<<jump 나>>', '-> 둘째', '    <<jump 라>>', '<<if $a>>']);
    expect(parseYarn(out, 'a').diagnostics).toEqual([]);
  });
});

// 1장_순서.yarn 과 같은 모양
const ORDER = J(
  '// 머리 주석: 순서는 이 노드 한 곳에서만 정한다.',
  'title: 순서_1장',
  '---',
  '// 게임이 넣는 값',
  '<<declare $판_결과 = "">>',
  '<<declare $지난_판 = 0>>',
  '',
  '<<if $지난_판 == 0>>',
  '    <<jump 판72>>',
  '<<elseif $지난_판 == 72>>',
  '    // 72 다음 메모',
  '    <<jump 판71>>',
  '<<elseif $지난_판 == 71>>',
  '    <<jump 판70>>',
  '<<elseif $지난_판 == 70>>',
  '    <<jump 판69>>',
  '<<elseif $지난_판 == 69>>',
  '    <<jump 판68>>',
  '<<elseif $지난_판 == 68>>',
  '    <<jump 판65>>',
  '<<elseif $지난_판 == 65>>',
  '    <<jump 닫는_장면>>',
  '<<endif>>',
  '// 끝 주석',
  '===',
  '',
);
const stage = (n: number, extra = false) => extra
  ? J(`title: 판${n}`, '---', `<<jump 판${n}_본밤>>`, '===', `title: 판${n}_본밤`, '---', '<<if $판_결과 == "패">>', `    <<jump 판${n}_본밤>>`, '<<endif>>', `<<set $지난_판 = ${n}>>`, '<<jump 순서_1장>>', '===', '')
  : J(`title: 판${n}`, '---', '파이몬: 대사', `<<set $지난_판 = ${n}>>`, '<<jump 순서_1장>>', '===', '');
const FILES = () => [
  parseYarn(J('title: 여는_장면', '---', '<<jump 순서_1장>>', '==='), '0.yarn'),
  parseYarn(ORDER, '순서.yarn'),
  parseYarn(stage(72, true), '72.yarn'),
  ...[71, 70, 69, 68, 65].map((n) => parseYarn(stage(n), `${n}.yarn`)),
  parseYarn(stage(67), '67.yarn'), // 순서에서 빠진 판
  parseYarn(J('title: 닫는_장면', '---', '파이몬: 끝', '==='), '9.yarn'),
];

describe('판 순서 노드', () => {
  it('순서 노드를 알아보고 지금 순서를 셈한다', () => {
    const [o] = findOrders(FILES());
    expect(o).toBeDefined();
    expect(o!.node).toBe('순서_1장');
    expect(o!.variable).toBe('$지난_판');
    expect(o!.start).toBe('0');
    expect(o!.sequence).toEqual(['판72', '판71', '판70', '판69', '판68', '판65']);
    expect(o!.end).toBe('닫는_장면');
    expect(o!.missing).toEqual(['판67']);
    const s72 = o!.stages.find((s) => s.title === '판72')!;
    expect(s72.value).toBe('72');
    expect(s72.returners).toEqual(['판72_본밤']);
    expect(s72.members).toEqual(['판72', '판72_본밤']);
    expect(o!.ifLine).toBe(8);
    expect(o!.endifLine).toBe(23);
  });
  it('끝 장면에서 판으로 돌아가는 선택지가 있어도 끝 장면은 판이 아니다', () => {
    const files = FILES().map((f) => (f.path === '9.yarn'
      ? parseYarn(J('title: 닫는_장면', '---', '파이몬: 끝', '-> 다시 한 판', '    <<jump 판65>>', '==='), f.path) : f));
    const [o] = findOrders(files);
    expect(o!.sequence).toEqual(['판72', '판71', '판70', '판69', '판68', '판65']);
    expect(o!.end).toBe('닫는_장면');
    expect(o!.stages.map((s) => s.title)).not.toContain('닫는_장면');
  });
  it('순서 모양이 아니면 알아보지 않는다', () => {
    const files = [parseYarn(J('title: 가', '---', '<<if $a == 1>>', '    <<jump 나>>', '    파이몬: 대사', '<<elseif $a == 2>>', '    <<jump 다>>', '<<endif>>', '==='), 'a'),
      parseYarn(J('title: 나', '---', '<<set $a = 1>>', '<<jump 가>>', '===', 'title: 다', '---', '<<set $a = 2>>', '<<jump 가>>', '==='), 'b')];
    expect(findOrders(files)).toEqual([]);
  });
  it('순서 바꾸기 규칙: 건너뛰기, 넣기, 옮기기', () => {
    const seq = ['판72', '판71', '판70', '판69', '판68'];
    expect(orderAfter(seq, '판72', '판68')).toEqual(['판72', '판68']);
    expect(orderAfter(seq, '판71', '판67')).toEqual(['판72', '판71', '판67', '판70', '판69', '판68']);
    expect(orderAfter(seq, '판69', '판71')).toEqual(['판72', '판70', '판69', '판71', '판68']);
    expect(orderAfter(seq, null, '판70')).toEqual(['판70', '판69', '판68']);
    expect(orderAfter(seq, '판67', '판70')).toEqual(['판72', '판71', '판67', '판70', '판69', '판68']);
    expect(orderEndAfter(seq, '판71')).toEqual(['판72', '판71']);
  });
  it('데모 A길(72 → 68 → 65)로 if 사슬만 다시 쓴다', () => {
    const [o] = findOrders(FILES());
    let seq = orderAfter(o!.sequence, '판72', '판68');
    seq = orderAfter(seq, '판68', '판65');
    expect(seq).toEqual(['판72', '판68', '판65']);
    const out = rewriteOrder(ORDER, o!, seq, o!.end);
    expect(out).toBe(J(
      '// 머리 주석: 순서는 이 노드 한 곳에서만 정한다.',
      'title: 순서_1장',
      '---',
      '// 게임이 넣는 값',
      '<<declare $판_결과 = "">>',
      '<<declare $지난_판 = 0>>',
      '',
      '<<if $지난_판 == 0>>',
      '    <<jump 판72>>',
      '<<elseif $지난_판 == 72>>',
      '    <<jump 판68>>',
      '<<elseif $지난_판 == 68>>',
      '    <<jump 판65>>',
      '<<elseif $지난_판 == 65>>',
      '    <<jump 닫는_장면>>',
      '    // 72 다음 메모',
      '<<endif>>',
      '// 끝 주석',
      '===',
      '',
    ));
    // 다시 읽으면 같은 순서, 빠진 판은 '순서에 없음'
    const files = FILES().map((f) => (f.path === '순서.yarn' ? parseYarn(out, f.path) : f));
    const [o2] = findOrders(files);
    expect(o2!.sequence).toEqual(['판72', '판68', '판65']);
    expect(o2!.missing.sort()).toEqual(['판67', '판69', '판70', '판71'].sort());
    // 빠진 판을 다시 넣기
    const back = rewriteOrder(out, o2!, orderAfter(o2!.sequence, '판72', '판71'), o2!.end);
    const [o3] = findOrders(files.map((f) => (f.path === '순서.yarn' ? parseYarn(back, f.path) : f)));
    expect(o3!.sequence).toEqual(['판72', '판71', '판68', '판65']);
  });
  it('판 끝의 set 은 바꾸지 않는다', () => {
    const [o] = findOrders(FILES());
    const out = rewriteOrder(ORDER, o!, ['판65', '판72'], o!.end);
    expect(out).toContain('<<if $지난_판 == 0>>\n    <<jump 판65>>\n<<elseif $지난_판 == 65>>\n    <<jump 판72>>\n<<elseif $지난_판 == 72>>\n    <<jump 닫는_장면>>');
    expect(stage(72, true)).toContain('<<set $지난_판 = 72>>');
  });
});

describe('노드 지우기', () => {
  const src = ['// 머리 주석', 'title: 가', 'position: 1,2', '---', '대사 하나', '===', '', 'title: 나', '---', '<<jump 가>>', '===', '', 'title: 다', '---', '끝', '==='].join('\n');
  const node = (t: string) => parseYarn(src, 'a.yarn').nodes.find((n) => n.title === t)!;
  it('가운데 노드: 노드와 뒤 빈 줄만 지운다', () => {
    expect(removeNode(src, node('나'))).toBe(['// 머리 주석', 'title: 가', 'position: 1,2', '---', '대사 하나', '===', '', 'title: 다', '---', '끝', '==='].join('\n'));
  });
  it('첫 노드: 머리글(position)까지, 파일 머리 주석은 남긴다', () => {
    expect(removeNode(src, node('가')).split('\n').slice(0, 3)).toEqual(['// 머리 주석', 'title: 나', '---']);
  });
  it('마지막 노드: 앞 빈 줄을 지운다, CRLF 유지', () => {
    const crlf = src.replace(/\n/gu, '\r\n');
    const n = parseYarn(crlf, 'a.yarn').nodes.find((x) => x.title === '다')!;
    expect(removeNode(crlf, n)).toBe(['// 머리 주석', 'title: 가', 'position: 1,2', '---', '대사 하나', '===', '', 'title: 나', '---', '<<jump 가>>', '==='].join('\r\n'));
  });
});
