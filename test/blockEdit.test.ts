import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildBlocks, bodySlots, clauseRange, commentLine, editRawText, elseifAt, findByKey, flatten, formatCondition, insertAtSlot, insertRawAt,
  keyAtLine, lineTextProblem, makeLine, moveLines, moveTarget, orderKeys, parseSimpleCondition, setClauseCondition, setCommentText,
  setDeclareParts, setJumpTarget, setLineCondition, setLineParts, setSetParts, unescapeText, valueFromDisplay, valueToDisplay,
  type Block, type Body, type IfBlock, type OptionsBlock,
} from '../src/yarn/blockEdit.js';
import { getLine, lineList, setCommand } from '../src/yarn/lineEdit.js';
import { Ctx, parseLineText, parseYarn } from '../src/yarn/parse.js';

/** 여러 문법을 섞은 견본(예제 파일 외에 새로 만든 것) */
const SAMPLE = [
  '// 파일 머리 주석',
  '#파일태그',
  'title: 시작',
  'tags: 여는',
  'position: 10,20',
  '---',
  '// 장면 메모',
  '<<declare $용기 = 0>>',
  '파이몬: 안녕. #line:a01',
  '해설 한 줄. 1/2 쪽.',
  '',
  '<<연출 "문 열림">> // 소리도',
  '-> 들어간다 <<if $용기 > 1>> #line:o1',
  '    파이몬: 좋아.',
  '    <<set $용기 += 1>>',
  '-> 돌아간다',
  '<<if $판_결과 == "패">>',
  '    // 진 경우',
  '    안드로: 졌군.',
  '<<elseif $판_결과 == "승">>',
  '    안드로: 이겼군 [b]굵게[/b] \\# 끝.',
  '<<else>>',
  '<<endif>>',
  '=> 무작위 하나',
  '=> 무작위 둘',
  '<<wait 1>> 한 줄 두 문장',
  '<<once>>',
  '    처음만.',
  '<<endonce>>',
  '<<jump 끝>>',
  '===',
  '',
  'title: 빈노드',
  '---',
  '',
  '===',
  '',
  'title: 끝',
  '---',
  '\t탭 들여쓴 해설',
  '<<if $밤>>',
  '\t밤이다.',
  '<<endif>>',
  '<<return>>',
  '===',
  '',
].join('\n');

function examples(): { name: string; text: string }[] {
  const dir = join(__dirname, '..', 'examples', 'game2-1장', 'dialogue');
  return readdirSync(dir).filter((f) => f.endsWith('.yarn')).map((f) => ({ name: f, text: readFileSync(join(dir, f), 'utf8') }));
}
const ALL = [{ name: 'SAMPLE', text: SAMPLE }, { name: 'CRLF', text: SAMPLE.replace(/\n/gu, '\r\n') }, { name: 'BOM', text: '﻿' + SAMPLE }, ...examples()];

function eachBlock(b: Body, fn: (blk: Block, body: Body) => void) {
  for (const blk of b.blocks) {
    fn(blk, b);
    if (blk.kind === 'options') for (const it of blk.items) eachBlock(it.body, fn);
    if (blk.kind === 'if') for (const c of blk.clauses) eachBlock(c.body, fn);
  }
}

/** 고친 줄 말고 나머지 줄이 그대로인지 */
function sameExcept(before: string, after: string, changed: number[]) {
  const a = lineList(before); const b = lineList(after);
  expect(b.length).toBe(a.length);
  a.forEach((l, i) => { if (!changed.includes(i + 1)) expect(b[i]).toBe(l); });
}

describe('블록 나무', () => {
  it.each(ALL)('$name: 노드 몸통의 빈 줄 아닌 줄은 모두 어떤 블록이 맡는다(잃는 줄 없음)', ({ text }) => {
    const doc = buildBlocks(text);
    const lines = lineList(text);
    for (const n of doc.nodes) {
      const own = new Set<number>();
      for (const b of n.body.blocks) for (let l = b.line; l <= b.last; l++) own.add(l);
      for (let l = n.bodyStart; l < n.endLine; l++) if (lines[l - 1]!.trim()) expect(own.has(l), `${l}: ${lines[l - 1]}`).toBe(true);
      // 블록끼리 겹치지 않고 순서대로
      const bs = n.body.blocks;
      for (let k = 1; k < bs.length; k++) expect(bs[k]!.line).toBeGreaterThan(bs[k - 1]!.last);
    }
  });

  it('종류를 알맞게 읽는다', () => {
    const doc = buildBlocks(SAMPLE);
    const kinds = doc.nodes[0]!.body.blocks.map((b) => b.kind + (b.kind === 'raw' ? `(${b.label})` : ''));
    expect(kinds).toEqual(['comment', 'declare', 'line', 'line', 'command', 'options', 'if', 'options', 'raw(한 줄에 두 문장)', 'raw(처음 한 번(once))', 'jump']);
    const opts = doc.nodes[0]!.body.blocks[5] as OptionsBlock;
    expect(opts.items.map((o) => o.text)).toEqual(['들어간다', '돌아간다']);
    expect(opts.items[0]!.condition).toBe('$용기 > 1');
    expect(opts.items[0]!.body.blocks.map((b) => b.kind)).toEqual(['line', 'set']);
    expect(opts.items[1]!.body.blocks).toEqual([]);
    const iff = doc.nodes[0]!.body.blocks[6] as IfBlock;
    expect(iff.clauses.map((c) => c.keyword)).toEqual(['if', 'elseif', 'else']);
    expect(iff.clauses[0]!.body.blocks.map((b) => b.kind)).toEqual(['comment', 'line']);
    expect(iff.endLine).toBe(23);
    expect(iff.clauses[2]!.body.blocks).toEqual([]);
    expect(iff.clauses[2]!.body.at).toBe(23);
    expect(iff.clauses[2]!.body.indent).toBe('    ');
    const rnd = doc.nodes[0]!.body.blocks[7] as OptionsBlock;
    expect(rnd.random).toBe(true);
    // 화면 글은 막음 글자를 푼 것
    const won = iff.clauses[1]!.body.blocks[0]!;
    expect(won.kind === 'line' && won.text).toBe('이겼군 [b]굵게[/b] # 끝.');
    // 빈 노드: --- 다음 빈 줄을 바꿔 넣는다
    expect(doc.nodes[1]!.body).toMatchObject({ blocks: [], at: 35, replaceBlank: true });
    // 탭 들여쓰기 파일 조각
    expect(doc.nodes[2]!.body.blocks.map((b) => b.kind)).toEqual(['line', 'if', 'raw']);
  });

  it.each(ALL)('$name: 아무것도 안 바꾸고 다시 쓰면 글이 그대로', ({ text }) => {
    const doc = buildBlocks(text);
    let t = text;
    const get = (l: number) => getLine(t, l)!;
    const put = (l: number, s: string) => { expect(s).toBe(get(l)); };
    for (const n of doc.nodes) {
      eachBlock(n.body, (b) => {
        switch (b.kind) {
          case 'line': put(b.line, setLineParts(get(b.line), b.speaker, b.text)); put(b.line, setLineCondition(get(b.line), b.condition)); break;
          case 'comment': put(b.line, setCommentText(get(b.line), b.text)); break;
          case 'set': put(b.line, setSetParts(get(b.line), b.variable, b.op, b.expression)); break;
          case 'declare': put(b.line, setDeclareParts(get(b.line), b.variable, b.expression, b.type)); break;
          case 'jump': if (b.target) put(b.line, setJumpTarget(get(b.line), b.target)); break;
          case 'command': put(b.line, setCommand(get(b.line), b.name, b.args)); break;
          case 'options': for (const o of b.items) { put(o.line, setLineParts(get(o.line), o.speaker, o.text)); put(o.line, setLineCondition(get(o.line), o.condition)); } break;
          case 'if': for (const c of b.clauses) if (c.condition) put(c.line, setClauseCondition(get(c.line), c.condition)); break;
          default: break;
        }
      });
    }
    t = text;
    expect(t).toBe(text);
  });
});

describe('대사 고치기와 자동 막음', () => {
  /** 게임에서 보일 글(parse 결과에서 \[ \] \: 를 푼 것) */
  const shown = (line: string) => {
    const lt = parseLineText(line.trim(), 1, new Ctx('t'));
    return { speaker: lt.speaker, text: lt.text.replace(/\\([[\]:])/gu, '$1'), tags: lt.tags, condition: lt.condition };
  };

  it('친 글자 그대로 게임에 보인다(# [ ] // << { } \\)', () => {
    for (const typed of ['50# 할인 [웃음] a//b', '<<명령 아님>>', '{괄호} 와 } 하나', '역\\빗금', '1/2 와 3 < 4 > 2', '#처음', '-> 화살표로 시작', '// 주석 아님']) {
      const line = makeLine('', undefined, typed);
      const p = parseYarn(`title: a\n---\n${line}\n===\n`, 't');
      expect(p.diagnostics.filter((d) => d.severity === 'error'), `${typed} → ${line}`).toEqual([]);
      const st = p.nodes[0]!.body[0]!;
      expect(st.kind, line).toBe('line');
      expect(shown(line).text, line).toBe(typed);
      expect(unescapeText(line).display).toBe(typed);
    }
  });

  it('화자 있는 대사도', () => {
    const line = makeLine('    ', '파이몬', '#3 번 [쉿]');
    expect(line).toBe('    파이몬: \\#3 번 \\[쉿\\]');
    expect(shown(line)).toMatchObject({ speaker: '파이몬', text: '#3 번 [쉿]' });
  });

  it('안 바뀐 앞뒤는 원문 그대로(이미 있던 마크업·변수 유지)', () => {
    expect(editRawText('안녕 [b]굵게[/b] {$이름} 끝', '안녕 [b]굵게[/b] {$이름} 끝!')).toBe('안녕 [b]굵게[/b] {$이름} 끝!');
    expect(editRawText('가 \\# 나', '가 # 나 #')).toBe('가 \\# 나 \\#');
    // 한 글자씩 쳐도 // 가 주석이 되지 않는다
    let raw = '';
    for (const s of ['a', 'a/', 'a//', 'a//b']) raw = editRawText(raw, s);
    expect(raw).toBe('a/\\/b');
    // 변수 자리를 반쯤 지우면 남은 글자는 글자 그대로
    expect(editRawText('값 {$돈} 원', '값 {$돈 원')).toBe('값 \\{$돈 원');
  });

  it('변수 자리 넣기', () => {
    expect(insertRawAt('안녕 \\# 끝', 5, '{$이름}')).toBe('안녕 \\# {$이름}끝');
    expect(insertRawAt('', 0, '{$a}')).toBe('{$a}');
  });

  it('화자·글만 바꾸고 들여쓰기·-> 표시·조건·태그·주석은 그대로', () => {
    expect(setLineParts('    파이몬: 안녕. #line:a01', '파이몬', '잘 가.')).toBe('    파이몬: 잘 가. #line:a01');
    expect(setLineParts('    파이몬: 안녕. #line:a01', undefined, '잘 가.')).toBe('    잘 가. #line:a01');
    expect(setLineParts('해설. // 메모', '세레', '해설.')).toBe('세레: 해설. // 메모');
    expect(setLineParts('-> 들어간다 <<if $a>> #line:o1', undefined, '나간다')).toBe('-> 나간다 <<if $a>> #line:o1');
    expect(setLineParts('파이몬:  안녕', '파이몬', '안녕')).toBe('파이몬:  안녕');
    // 앞뒤 공백·줄바꿈은 정리
    expect(setLineParts('파이몬: 안녕', '파이몬', '  잘\n가  ')).toBe('파이몬: 잘 가');
    expect(lineTextProblem('===', undefined)).toBeTruthy();
    expect(lineTextProblem('안녕', undefined)).toBeUndefined();
  });

  it('선택지 조건 넣기·바꾸기·빼기', () => {
    expect(setLineCondition('-> 간다 #line:o1', '$용기 > 1')).toBe('-> 간다 <<if $용기 > 1>> #line:o1');
    expect(setLineCondition('-> 간다', '$a')).toBe('-> 간다 <<if $a>>');
    expect(setLineCondition('-> 간다 <<if $a>> #line:o1', '$b == "x"')).toBe('-> 간다 <<if $b == "x">> #line:o1');
    expect(setLineCondition('-> 간다 <<if $a>> #line:o1', undefined)).toBe('-> 간다 #line:o1');
    expect(setLineCondition('-> 간다 <<if $a>>', undefined)).toBe('-> 간다');
  });
});

describe('명령·변수·넘어가기·주석 줄', () => {
  it('바꾸는 칸만 바꾸고 뒤 주석은 둔다', () => {
    expect(setSetParts('  <<set $a = 1>> // 메모', '$a', '+=', '2')).toBe('  <<set $a += 2>> // 메모');
    expect(setSetParts('<<set $a to 1>>', '$a', 'to', '1')).toBe('<<set $a to 1>>');
    expect(setDeclareParts('<<declare $a = "" as string>>', '$a', '"x"', 'string')).toBe('<<declare $a = "x" as string>>');
    expect(setJumpTarget('<<detour 가>>', '나')).toBe('<<detour 나>>');
    expect(setClauseCondition('    <<elseif $a == 1>>', '$a == 2')).toBe('    <<elseif $a == 2>>');
    expect(setCommentText('    // 메모', '새 메모')).toBe('    // 새 메모');
    expect(setCommentText('//붙인 메모', '고침')).toBe('// 고침');
    expect(commentLine('  ', '메모')).toBe('  // 메모');
  });

  it('조건 칸 나누기', () => {
    expect(parseSimpleCondition('$판_결과 == "패"')).toEqual({ variable: '$판_결과', op: '==', value: '"패"' });
    expect(parseSimpleCondition('$n is 3')).toEqual({ variable: '$n', op: '==', value: '3' });
    expect(parseSimpleCondition('$밤')).toEqual({ variable: '$밤', op: 'true', value: '' });
    expect(parseSimpleCondition('not $밤')).toEqual({ variable: '$밤', op: 'false', value: '' });
    expect(parseSimpleCondition('$a > 1 and $b')).toBeUndefined();
    expect(formatCondition({ variable: '$a', op: '>=', value: '2' })).toBe('$a >= 2');
    expect(formatCondition({ variable: '$a', op: 'false', value: '' })).toBe('not $a');
    expect(valueToDisplay('"패"')).toBe('패');
    expect(valueFromDisplay('패')).toBe('"패"');
    expect(valueFromDisplay('3')).toBe('3');
    expect(valueFromDisplay('true')).toBe('true');
    expect(valueFromDisplay('말 "따옴"')).toBe('"말 \\"따옴\\""');
  });
});

describe('옮기기', () => {
  const T = ['title: a', '---', '가: 하나 #line:1', '<<if $x>>', '    나: 둘', '<<endif>>', '-> 선택', '    다: 셋', '해설 넷', '===', ''].join('\n');

  it('조건 상자 안으로: 들여쓰기가 붙고 나머지 줄은 그대로', () => {
    const r = moveLines(T, 3, 3, 6, '    ');
    expect(lineList(r.text)).toEqual(['title: a', '---', '<<if $x>>', '    나: 둘', '    가: 하나 #line:1', '<<endif>>', '-> 선택', '    다: 셋', '해설 넷', '===', '']);
    expect(r.line).toBe(5);
  });

  it('선택지 밖으로: 들여쓰기가 빠진다', () => {
    const r = moveLines(T, 8, 8, 10, '');
    expect(lineList(r.text).slice(6, 9)).toEqual(['-> 선택', '해설 넷', '다: 셋']);
  });

  it('상자째 옮기면 안쪽도 같은 만큼', () => {
    const r = moveLines(T, 4, 6, 8, '    ');
    expect(lineList(r.text)).toEqual(['title: a', '---', '가: 하나 #line:1', '-> 선택', '    <<if $x>>', '        나: 둘', '    <<endif>>', '    다: 셋', '해설 넷', '===', '']);
  });

  it('제자리면 들여쓰기만, 자기 안으로는 안 된다', () => {
    expect(moveLines(T, 9, 9, 9, '    ').text).toBe(T.replace('해설 넷', '    해설 넷'));
    expect(() => moveLines(T, 4, 6, 5, '    ')).toThrow();
  });

  it('CRLF·BOM·탭 들여쓰기 유지', () => {
    const crlf = '﻿' + T.replace(/\n/gu, '\r\n');
    const r = moveLines(crlf, 3, 3, 6, '\t');
    expect(r.text.startsWith('﻿')).toBe(true);
    expect(r.text.includes('\n') && !/[^\r]\n/u.test(r.text)).toBe(true);
    expect(lineList(r.text)[4]).toBe('\t가: 하나 #line:1');
  });

  it('Alt+↑/↓: 한 자리씩, 상자 안팎으로', () => {
    const doc = buildBlocks(T);
    const body = doc.nodes[0]!.body;
    const first = body.blocks[0]!; // 가: 하나
    // 아래로: 조건 상자 안 첫 자리
    const down = moveTarget(body, first.key, 1)!;
    expect(down).toMatchObject({ at: 5, indent: '    ' });
    expect(moveTarget(body, first.key, -1)).toBeUndefined();
    // 해설 넷(마지막)을 위로: 선택지 안 끝
    const last = body.blocks[body.blocks.length - 1]!;
    expect(moveTarget(body, last.key, -1)).toMatchObject({ at: 9, indent: '    ' });
    // 문서 순서 목록에 자리·열림·닫힘이 짝지어 들어 있다
    const flat = flatten(body);
    expect(flat.filter((f) => f.t === 'open').length).toBe(flat.filter((f) => f.t === 'close').length);
  });
});

describe('넣기', () => {
  it('자리마다 앞 화자를 알려 준다', () => {
    const doc = buildBlocks(['title: a', '---', '가: 하나', '해설', '===', ''].join('\n'));
    const s = bodySlots(doc.nodes[0]!.body);
    expect(s.map((x) => [x.at, x.prevSpeaker])).toEqual([[3, undefined], [4, '가'], [5, undefined]]);
  });

  it('빈 노드에는 빈 줄을 바꿔 넣는다', () => {
    const t = 'title: a\n---\n\n===\n';
    const doc = buildBlocks(t);
    const s = bodySlots(doc.nodes[0]!.body)[0]!;
    expect(insertAtSlot(t, s, ['가: 하나'])).toBe('title: a\n---\n가: 하나\n===\n');
    expect(insertAtSlot(t, s, ['<<if $a>>', '<<endif>>'])).toBe('title: a\n---\n<<if $a>>\n<<endif>>\n===\n');
    expect(insertAtSlot('title: a\n---\n===\n', { at: 3 }, ['x'])).toBe('title: a\n---\nx\n===\n');
  });

  it('새 블록(아직 글에 없음)을 그려도 줄 번호는 실제 글 기준, key 는 넣은 뒤와 같다', () => {
    const t = ['title: a', '---', '가: 하나', '나: 둘', '===', ''].join('\n');
    const pend = buildBlocks(t, { at: 4, indent: '', speaker: '가' });
    const bs = pend.nodes[0]!.body.blocks;
    expect(bs.map((b) => [b.key, b.line, b.kind === 'line' && b.pending === true])).toEqual([['b3', 3, false], ['b4', 4, true], ['b5', 4, false]]);
    const after = buildBlocks(insertAtSlot(t, { at: 4 }, [makeLine('', '가', '셋')]));
    expect(after.nodes[0]!.body.blocks.map((b) => b.key)).toEqual(['b3', 'b4', 'b5']);
    // 선택지 묶음 끝에 새 선택지
    const o = ['title: a', '---', '-> 하나', '    가: 안', '===', ''].join('\n');
    const po = buildBlocks(o, { at: 5, indent: '', marker: '-> ' });
    const g = po.nodes[0]!.body.blocks[0] as OptionsBlock;
    expect(g.items.map((x) => [x.key, x.line, !!x.pending])).toEqual([['o3', 3, false], ['o5', 5, true]]);
    // 빈 노드 빈 줄 자리
    const pe = buildBlocks('title: a\n---\n\n===\n', { at: 3, indent: '', replaceBlank: true });
    expect(pe.nodes[0]!.body.blocks.map((b) => [b.key, b.line])).toEqual([['b3', 3]]);
  });

  it('조건 상자 갈래 자리와 지울 범위', () => {
    const doc = buildBlocks(SAMPLE);
    const iff = doc.nodes[0]!.body.blocks[6] as IfBlock;
    expect(elseifAt(iff)).toBe(22);
    expect(clauseRange(iff, 1)).toEqual([20, 21]);
    expect(clauseRange(iff, 0)).toBeUndefined();
  });
});

describe('찾기', () => {
  it('줄 → 가장 안쪽 블록, key → 블록', () => {
    const doc = buildBlocks(SAMPLE);
    expect(keyAtLine(doc, 14)).toBe('b14');
    expect(keyAtLine(doc, 13)).toBe('o13');
    expect(keyAtLine(doc, 22)).toBe('i17');
    expect(keyAtLine(doc, 4)).toBe('n3');
    expect(findByKey(doc, 'o16')?.kind).toBe('option');
    expect(orderKeys(doc).slice(0, 6)).toEqual(['m7', 'b8', 'b9', 'b10', 'b12', 'o13']);
    expect(orderKeys(doc, new Set(['시작']))[0]).toBe('b40');
  });
});
