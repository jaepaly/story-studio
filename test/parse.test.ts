import { describe, expect, it } from 'vitest';
import { parseYarn, walk } from '../src/yarn/parse.js';
import type { Stmt } from '../src/yarn/ast.js';

const errs = (src: string) => parseYarn(src, 't.yarn').diagnostics.filter((d) => d.severity === 'error');

describe('노드와 머리글', () => {
  it('한글 제목과 여러 노드를 읽는다', () => {
    const f = parseYarn('title: 여는_장면\ntags: 1장\n---\n파이몬: 안녕\n===\ntitle: 판72\n---\n===\n', 'a.yarn');
    expect(f.diagnostics).toEqual([]);
    expect(f.nodes.map((n) => n.title)).toEqual(['여는_장면', '판72']);
    expect(f.nodes[0]!.headers).toEqual([{ key: 'tags', value: '1장', line: 2 }]);
    expect(f.nodes[0]!.bodyStart).toBe(4);
  });
  it('띄어쓰기 든 제목, 빠진 title, 닫히지 않은 노드를 잡는다', () => {
    expect(errs('title: 여는 장면\n---\n===\n')[0]!.message).toMatch('쓸 수 없습니다');
    expect(errs('tags: x\n---\n===\n')[0]!.message).toMatch('title');
    expect(errs('title: a\n---\n대사\n')[0]!.message).toMatch('===');
  });
  it('파일 머리 태그', () => {
    expect(parseYarn('#파일태그 #둘\ntitle: a\n---\n===\n', 'x').fileTags).toEqual(['파일태그', '둘']);
  });
});

function body(src: string): Stmt[] {
  const f = parseYarn(`title: a\n---\n${src}\n===\n`, 't.yarn');
  return f.nodes[0]!.body;
}

describe('대사 줄', () => {
  it('화자, 표현식, 태그, 줄 끝 조건', () => {
    const [s] = body('안드로말리우스: 기록. 「{$고친_문장}」. <<if $판_결과 == "승">> #line:a1 #연출');
    expect(s).toMatchObject({
      kind: 'line', speaker: '안드로말리우스', text: '기록. 「{$고친_문장}」.',
      expressions: ['$고친_문장'], tags: ['line:a1', '연출'], condition: '$판_결과 == "승"',
    });
  });
  it('막은 콜론은 화자가 아니다', () => {
    const [s] = body('시간\\: 밤');
    expect(s).toMatchObject({ kind: 'line', speaker: undefined });
  });
  it('대사 중간의 # 는 오류로 알려 준다', () => {
    const e = errs('title: a\n---\n파이몬: 1#번 왕이 왔어요\n===\n');
    expect(e.length).toBeGreaterThan(0);
  });
  it('\\# 로 막으면 글자 그대로', () => {
    const [s] = body('파이몬: 1\\#번');
    expect(s).toMatchObject({ text: '1#번', tags: [] });
  });
  it('주석은 지운다, 한 글자 / 는 남긴다', () => {
    const [s] = body('파이몬: 반/반 // 메모');
    expect(s).toMatchObject({ text: '반/반' });
  });
  it('닫히지 않은 { 를 잡는다', () => {
    expect(errs('title: a\n---\n파이몬: {$x\n===\n').length).toBe(1);
  });
});

describe('명령과 흐름', () => {
  it('if / elseif / else / endif', () => {
    const [s] = body('<<if $a>>\n가\n<<elseif $b>>\n나\n<<else>>\n다\n<<endif>>');
    expect(s!.kind).toBe('if');
    if (s!.kind !== 'if') return;
    expect(s.clauses.map((c) => c.condition)).toEqual(['$a', '$b', undefined]);
    expect(s.clauses.map((c) => c.body.length)).toEqual([1, 1, 1]);
  });
  it('닫히지 않은 if, 짝 없는 endif', () => {
    expect(errs('title: a\n---\n<<if $a>>\n가\n===\n')[0]!.message).toMatch('endif');
    expect(errs('title: a\n---\n<<endif>>\n===\n')[0]!.message).toMatch('짝');
  });
  it('set, declare, jump, detour, 일반 명령', () => {
    const ss = body('<<declare $고친_문장 = "" as string>>\n<<set $횟수 += 1>>\n<<jump 판72>>\n<<detour {$다음}>>\n<<전투_시작 시험 "광맥을 지켜라">>');
    expect(ss.map((s) => s.kind)).toEqual(['declare', 'set', 'jump', 'jump', 'command']);
    expect(ss[0]).toMatchObject({ variable: '$고친_문장', expression: '""', type: 'string' });
    expect(ss[1]).toMatchObject({ variable: '$횟수', op: '+=', expression: '1' });
    expect(ss[2]).toMatchObject({ target: '판72', detour: false });
    expect(ss[3]).toMatchObject({ expression: '$다음', detour: true });
    expect(ss[4]).toMatchObject({ name: '전투_시작', args: '시험 "광맥을 지켜라"' });
  });
  it('표현식 명령의 문자열 안 >> 에서는 끝나지 않는다', () => {
    const [s] = body('<<if $a == "x >> y">>\n가\n<<endif>>');
    expect(s).toMatchObject({ kind: 'if' });
    if (s!.kind === 'if') expect(s.clauses[0]!.condition).toBe('$a == "x >> y"');
  });
  it('일반 명령 안의 " 는 특별하지 않다 (실제 문법과 같게)', () => {
    expect(errs('title: a\n---\n<<say 5" 판>>\n===\n')).toEqual([]);
  });
  it('명령 뒤 같은 줄의 대사', () => {
    const ss = body('<<wait 1>> 파이몬: 안녕');
    expect(ss.map((s) => s.kind)).toEqual(['command', 'line']);
    expect(ss[1]).toMatchObject({ line: 3, speaker: '파이몬' });
  });
  it('조건은 태그 앞, 하나만 / return 뒤 글 / set 뒤 태그는 오류', () => {
    expect(errs('title: a\n---\n안녕 #line:1 <<if $a>>\n===\n').length).toBe(1);
    expect(errs('title: a\n---\n안녕 <<if $a>> <<if $b>>\n===\n').length).toBe(1);
    expect(errs('title: a\n---\n<<return foo>>\n===\n').length).toBe(1);
    expect(errs('title: a\n---\n<<set $x = 1>> #t\n===\n').length).toBe(1);
    expect(errs('title: a\n---\n<<wait 1>> #t\n===\n')).toEqual([]);
  });
  it('문법이 허락하는 기호 제목(·, ①)은 받는다, 숫자 시작은 막는다', () => {
    expect(errs('title: 1장·시작\n---\n===\n').length).toBe(1);
    expect(errs('title: 장·시작①\n---\n===\n')).toEqual([]);
  });
  it('선택지: 들여 쓴 본문과 묶음', () => {
    const ss = body('파이몬: 고르세요.\n-> 지킨다\n    파이몬: 좋아요.\n    <<jump b>>\n-> 친다\n\n-> 다른 묶음');
    const opts = ss.filter((s) => s.kind === 'option');
    expect(opts.length).toBe(3);
    if (opts[0]!.kind !== 'option') return;
    expect(opts[0]!.body.map((s) => s.kind)).toEqual(['line', 'jump']);
    expect(opts.map((o) => o.kind === 'option' && o.newGroup)).toEqual([true, false, true]);
  });
  it('once / else / endonce', () => {
    const [s] = body('<<once>>\n처음\n<<else>>\n다음부터\n<<endonce>>');
    expect(s).toMatchObject({ kind: 'once' });
  });
  it('walk 는 안쪽 문장까지 돈다', () => {
    const ss = body('-> a\n    <<if $x>>\n        속\n    <<endif>>');
    const kinds: string[] = [];
    walk(ss, (s) => kinds.push(s.kind));
    expect(kinds).toEqual(['option', 'if', 'line']);
  });
});
