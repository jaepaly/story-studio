import { describe, expect, it } from 'vitest';
import { parseYarn } from '../src/yarn/parse.js';
import { Playthrough, Runner, evaluate, parseExpression, type RunEvent, type RunnerOptions, type Value } from '../src/yarn/runtime.js';

const file = (src: string, path = 'a.yarn') => parseYarn(src, path);
const node = (title: string, body: string) => `title: ${title}\n---\n${body}\n===\n`;

/** 선택 없이 끝(또는 선택지)까지 돌려 이벤트를 모은다. 명령은 그냥 지나간다. */
function runAll(r: Runner, choices: number[] = []): RunEvent[] {
  const out: RunEvent[] = [];
  for (let n = 0; n < 1000; n++) {
    const e = r.next();
    out.push(e);
    if (e.type === 'end' || (e.type === 'error' && e.fatal)) return out;
    if (e.type === 'options') {
      const c = choices.shift();
      if (c === undefined) return out;
      r.choose(c);
    }
  }
  throw new Error('끝나지 않음');
}
const texts = (es: RunEvent[]) => es.flatMap((e) => (e.type === 'line' ? [e.speaker ? `${e.speaker}: ${e.text}` : e.text] : []));
const run = (src: string, opts: RunnerOptions = {}, choices: number[] = []) => runAll(new Runner([file(src)], opts), choices);

const ev = (src: string, vars: Record<string, Value> = {}) =>
  evaluate(parseExpression(src), { getVar: (n) => vars[n]!, call: () => { throw new Error('함수 없음'); } });

describe('표현식', () => {
  it('사칙연산과 우선순위, 단항 -', () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('(1 + 2) * 3')).toBe(9);
    expect(ev('-2 * 3 + 10 % 4')).toBe(-4);
    expect(ev('7 / 2')).toBe(3.5);
    expect(ev('$a - -1', { $a: 4 })).toBe(5);
  });
  it('비교·같음과 글자 단어 연산자', () => {
    expect(ev('3 > 2 and 2 >= 2')).toBe(true);
    expect(ev('1 lt 2 && 2 lte 2 && 3 gt 2 && 3 gte 3')).toBe(true);
    expect(ev('$x is "패"', { $x: '패' })).toBe(true);
    expect(ev('$x eq "승"', { $x: '패' })).toBe(false);
    expect(ev('$x neq "승"', { $x: '패' })).toBe(true);
    expect(ev('1 != 1 or not false')).toBe(true);
    expect(ev('true xor true')).toBe(false);
    expect(ev('true ^ false')).toBe(true);
    expect(ev('!true || false')).toBe(false);
  });
  it('글 이어 붙이기', () => {
    expect(ev('"광맥" + "을"')).toBe('광맥을');
    expect(ev('"판" + 72')).toBe('판72');
    expect(ev('"a \\" b"')).toBe('a " b');
  });
  it('종류가 안 맞으면 오류', () => {
    expect(() => ev('"a" * 2')).toThrow('숫자');
    expect(() => ev('1 and true')).toThrow('참거짓');
    expect(() => ev('1 +')).toThrow();
  });
});

describe('대사·조건·변수', () => {
  it('{표현식}을 채우고 줄 조건이 거짓이면 건너뛴다', () => {
    const es = run(node('a', [
      '<<declare $n = 2>>',
      '<<declare $이름 = "파이몬">>',
      '{$이름}: 남은 판은 {$n + 1}개',
      '안 보임 <<if $n > 5>>',
      '보임 <<if $n == 2>> #line:1',
    ].join('\n')));
    expect(texts(es)).toEqual(['파이몬: 남은 판은 3개', '보임']);
    const last = es.filter((e) => e.type === 'line').pop()!;
    expect(last).toMatchObject({ file: 'a.yarn', line: 7, node: 'a', tags: ['line:1'] });
    expect(es.at(-1)!.type).toBe('end');
  });
  it('set 의 모든 연산자', () => {
    const r = new Runner([file(node('a', [
      '<<declare $a = 10>>', '<<set $a += 5>>', '<<set $a -= 3>>', '<<set $a *= 2>>', '<<set $a /= 4>>', '<<set $a %= 4>>',
      '<<set $b to "x">>', '<<set $b += "y">>',
    ].join('\n')))]);
    runAll(r);
    expect(r.variables()).toMatchObject({ $a: 2, $b: 'xy' });
  });
  it('if / elseif / else', () => {
    const src = node('a', '<<if $k == 1>>\n하나\n<<elseif $k == 2>>\n둘\n<<else>>\n그 밖\n<<endif>>\n끝');
    expect(texts(run(src, { vars: { $k: 1 } }))).toEqual(['하나', '끝']);
    expect(texts(run(src, { vars: { $k: 2 } }))).toEqual(['둘', '끝']);
    expect(texts(run(src, { vars: { $k: 9 } }))).toEqual(['그 밖', '끝']);
  });
  it('값 없는 변수는 오류를 내고 멈추지 않는다', () => {
    const es = run(node('a', '<<if $판_결과 == "패">>\n짐\n<<endif>>\n계속'));
    expect(es[0]).toMatchObject({ type: 'error', fatal: false, line: 3 });
    expect((es[0] as { message: string }).message).toMatch('$판_결과');
    expect(texts(es)).toEqual(['계속']);
  });
  it('게임변수는 vars 로 넣고 선언값보다 앞선다', () => {
    const src = node('a', '<<declare $판_결과 = "">>\n<<if $판_결과 == "패">>\n짐\n<<endif>>');
    expect(texts(run(src, { vars: { $판_결과: '패' } }))).toEqual(['짐']);
    expect(texts(run(src))).toEqual([]);
  });
  it('모르는 함수는 오류 이벤트, 대사는 {?} 로', () => {
    const es = run(node('a', '값은 {없는_함수(1)}'));
    expect(es[0]).toMatchObject({ type: 'error', fatal: false });
    expect(texts(es)).toEqual(['값은 {?}']);
  });
  it('내장 함수', () => {
    const es = run(node('a', '{round(2.6)} {floor(2.6)} {ceil(2.1)} {int(-2.7)} {string(3) + "개"} {number("4") + 1} {bool(1)} {random_range(3, 3)} {dice(1)}'));
    expect(texts(es)).toEqual(['3 2 3 -2 3개 5 True 3 1']);
    const r = run(node('a', '{random() < 1}'));
    expect(texts(r)).toEqual(['True']);
  });
});

describe('선택지', () => {
  const src = node('a', [
    '<<declare $돈 = 0>>',
    '파이몬: 고르세요.',
    '-> 지킨다',
    '    파이몬: 좋아요.',
    '-> 산다 <<if $돈 > 10>>',
    '    파이몬: 부자네요.',
    '-> 도망간다',
    '',
    '-> 다른 묶음',
    '끝',
  ].join('\n'));
  it('조건이 거짓인 선택지는 고를 수 없다고 표시', () => {
    const es = run(src);
    const o = es.at(-1)!;
    expect(o.type).toBe('options');
    if (o.type !== 'options') return;
    expect(o.options.map((x) => [x.text, x.available])).toEqual([['지킨다', true], ['산다', false], ['도망간다', true]]);
    expect(o.options[1]!.condition).toBe('$돈 > 10');
    expect(o.options[0]).toMatchObject({ file: 'a.yarn', line: 5 });
  });
  it('고르면 본문을 돌고 묶음 뒤로 이어진다', () => {
    expect(texts(run(src, {}, [0, 0]))).toEqual(['파이몬: 고르세요.', '파이몬: 좋아요.', '끝']);
    expect(texts(run(src, {}, [2, 0]))).toEqual(['파이몬: 고르세요.', '끝']);
  });
  it('고를 수 없는 선택지를 고르면 던진다', () => {
    const r = new Runner([file(src)]);
    runAll(r);
    expect(() => r.choose(1)).toThrow('고를 수 없는');
  });
  it('once 선택지는 한 번 고르면 다시 안 나온다', () => {
    const s = node('a', '-> 처음만 <<once>>\n    한 번\n-> 다시\n<<jump a>>');
    const r = new Runner([file(s)]);
    const first = runAll(r, [0]).find((e) => e.type === 'options');
    // 두 번째 선택지 묶음
    const e2 = runAll(r).at(-1)!;
    expect(first?.type === 'options' && first.options.map((o) => o.available)).toEqual([true, true]);
    expect(e2.type === 'options' && e2.options.map((o) => o.available)).toEqual([false, true]);
  });
});

describe('once 블록', () => {
  it('처음 한 번만 본문, 그다음은 else', () => {
    const s = node('a', '<<once>>\n처음\n<<else>>\n또\n<<endonce>>\n-> 다시\n    <<jump a>>\n-> 그만');
    expect(texts(run(s, {}, [0, 0, 1]))).toEqual(['처음', '또', '또']);
  });
  it('once if 조건', () => {
    const s = node('a', '<<once if $x>>\n처음\n<<endonce>>\n끝');
    expect(texts(run(s, { vars: { $x: false } }))).toEqual(['끝']);
  });
});

describe('노드 넘어가기', () => {
  it('다른 파일의 노드로 jump', () => {
    const r = new Runner([file(node('a', '하나\n<<jump b>>\n안 보임'), '1.yarn'), file(node('b', '둘'), '2.yarn')], { start: 'a' });
    const es = runAll(r);
    expect(texts(es)).toEqual(['하나', '둘']);
    expect(es.filter((e) => e.type === 'line').map((e) => (e as { file: string }).file)).toEqual(['1.yarn', '2.yarn']);
  });
  it('detour 와 return', () => {
    const r = new Runner([file(node('a', '전\n<<detour b>>\n후') + node('b', '들름\n<<return>>\n안 보임'))]);
    expect(texts(runAll(r))).toEqual(['전', '들름', '후']);
  });
  it('detour 한 노드가 끝나면 돌아온다', () => {
    const r = new Runner([file(node('a', '전\n<<detour b>>\n후') + node('b', '들름'))]);
    expect(texts(runAll(r))).toEqual(['전', '들름', '후']);
  });
  it('visited / visited_count 는 노드를 나가야 센다', () => {
    const s = node('a', '{visited("a")} {visited_count("b")}\n<<detour b>>\n<<detour b>>\n{visited_count("b")} {visited("b")}') + node('b', '');
    expect(texts(run(s))).toEqual(['False 0', '2 True']);
  });
  it('없는 노드로 넘어가면 더 진행하지 않는 오류', () => {
    const es = run(node('a', '하나\n<<jump 없는_노드>>\n안 보임'));
    expect(es.at(-1)).toMatchObject({ type: 'error', fatal: true, line: 4 });
    expect(texts(es)).toEqual(['하나']);
  });
  it('없는 시작 노드', () => {
    const es = run(node('a', '하나'), { start: '없음' });
    expect(es[0]).toMatchObject({ type: 'error', fatal: true });
  });
  it('표현식 jump', () => {
    expect(texts(run(node('a', '<<jump {"b"}>>') + node('b', '둘')))).toEqual(['둘']);
  });
  it('stop 은 끝내고, 대사 없이 도는 반복은 멈춘다', () => {
    expect(run(node('a', '하나\n<<stop>>\n안 보임')).map((e) => e.type)).toEqual(['line', 'end']);
    expect(run(node('a', '<<jump a>>')).at(-1)).toMatchObject({ type: 'error', fatal: true });
  });
});

describe('명령', () => {
  it('게임 명령은 이벤트로, wait 는 지나간다', () => {
    const es = run(node('a', '<<wait 1>>\n<<전투_시작 시험 "광맥을 {$n}">>\n<<모르는_것>>'), { commands: ['전투_시작'], vars: { $n: 3 } });
    expect(es.slice(0, 2)).toMatchObject([
      { type: 'command', name: '전투_시작', args: '시험 "광맥을 3"', known: true, line: 4 },
      { type: 'command', name: '모르는_것', known: false },
    ]);
  });
});

describe('무작위 줄 묶음', () => {
  const src = node('a', '=> 하나\n=> 둘\n=> 셋\n=> 넷 <<if false>>\n끝');
  it('씨앗이 같으면 같은 줄, 조건이 거짓인 줄은 안 고른다', () => {
    const pick = (seed: number) => texts(run(src, { seed }))[0];
    expect(pick(42)).toBe(pick(42));
    const seen = new Set<string>();
    for (let s = 1; s <= 60; s++) seen.add(pick(s)!);
    expect([...seen].sort()).toEqual(['둘', '셋', '하나']);
    expect(texts(run(src, { seed: 7 }))[1]).toBe('끝');
  });
  it('고른 줄의 본문도 돈다', () => {
    expect(texts(run(node('a', '=> 하나\n    하나 뒤'), { seed: 1 }))).toEqual(['하나', '하나 뒤']);
  });
});

describe('한 판 기록(Playthrough)', () => {
  const files = [file(node('a', '하나\n<<연출 나팔>>\n둘\n-> 가\n    가 뒤\n-> 나\n셋'))];
  it('선택지·명령에서 멈추고, 한 칸씩 되돌린다', () => {
    let p = new Playthrough(files, {});
    p.advance();
    expect(p.log.map((e) => e.type)).toEqual(['line', 'command']);
    p.advance();
    expect(p.awaitingChoice).toBe(true);
    p.choose(0);
    p.advance();
    expect(texts(p.log)).toEqual(['하나', '둘', '가 뒤', '셋']);
    expect(p.ended).toBe(true);

    p = p.undo(); // end 를 지움
    expect(p.last?.type).toBe('line');
    p = p.undo().undo(); // 셋, 가 뒤
    expect(p.last).toMatchObject({ type: 'options', chosen: 0 });
    p = p.undo(); // 고르기 전으로
    expect(p.awaitingChoice).toBe(true);
    p.choose(1);
    p.advance();
    expect(texts(p.log)).toEqual(['하나', '둘', '셋']);
  });
  it('stepLines 면 대사마다 멈춘다', () => {
    const p = new Playthrough(files, {});
    p.advance(true);
    expect(p.log.length).toBe(1);
  });
});
