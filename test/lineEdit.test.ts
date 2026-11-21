import { describe, expect, it } from 'vitest';
import {
  changedLines, deleteLines, escapeTraps, getLine, ifTemplate, indentUnit, insertLines, lineList, lineTraps, makeCommand, makeDialogue,
  narrationLooksLikeSpeaker, optionsTemplate, replaceLine, setCommand, setDialogue, speakerProblem, splitCommandLine, splitLine,
  splitSpeaker, stmtLastLine,
} from '../src/yarn/lineEdit.js';
import { parseYarn } from '../src/yarn/parse.js';
import type { Stmt } from '../src/yarn/ast.js';

const SRC = [
  '// 파일 머리 주석',
  'title: 시작',
  '---',
  '// 장면 주석',
  '파이몬: 안녕. #line:a01',
  '해설 한 줄',
  '',
  '<<연출 "문 열림">> // 소리도',
  '-> 들어간다 <<if $용기 > 1>> #line:o1',
  '    파이몬: 좋아.',
  '-> 돌아간다',
  '<<if $밤>>',
  '    밤이다.',
  '<<else>>',
  '<<endif>>',
  '===',
  '',
].join('\n');

/** 고친 줄 말고 나머지 줄이 그대로인지 */
function sameExcept(before: string, after: string, changed: number[]) {
  const a = lineList(before); const b = lineList(after);
  expect(b.length).toBe(a.length);
  a.forEach((l, i) => { if (!changed.includes(i + 1)) expect(b[i]).toBe(l); });
}

describe('줄 나누기', () => {
  it('들여쓰기·선택지 표시·본문·꼬리로 나누고 다시 붙이면 원문', () => {
    for (const l of lineList(SRC)) {
      const p = splitLine(l);
      expect(p.indent + p.marker + p.body + p.tail).toBe(l);
    }
    expect(splitLine('-> 들어간다 <<if $용기 > 1>> #line:o1')).toEqual({ indent: '', marker: '-> ', body: '들어간다', tail: ' <<if $용기 > 1>> #line:o1' });
    expect(splitLine('    파이몬: 좋아. #line:x // 메모').tail).toBe(' #line:x // 메모');
  });
  it('막은 글자와 {…} 안의 # 는 꼬리가 아니다', () => {
    expect(splitLine('파이몬: 9\\#번 {"#"} 이다 #line:a').body).toBe('파이몬: 9\\#번 {"#"} 이다');
  });
  it('태그 뒤에 글이 이어지면(대사 안 #) 통째로 본문', () => {
    expect(splitLine('9번 #방 이다').body).toBe('9번 #방 이다');
  });
  it('화자 나누기', () => {
    expect(splitSpeaker('파이몬: 안녕')).toEqual({ speaker: '파이몬', prefix: '파이몬: ', text: '안녕' });
    expect(splitSpeaker('그냥 글').speaker).toBeUndefined();
    expect(splitSpeaker('{$이름}: 안녕').speaker).toBe('{$이름}');
    expect(splitSpeaker('시간 \\: 밤').speaker).toBeUndefined();
    expect(splitSpeaker('[b]강조[/b]: 글').speaker).toBeUndefined();
  });
});

describe('대사 고치기', () => {
  it('글만 바꾸면 화자·태그·들여쓰기는 그대로, 다른 줄은 한 글자도 안 바뀐다', () => {
    const line = getLine(SRC, 5)!;
    const next = replaceLine(SRC, 5, setDialogue(line, '파이몬', '반가워.'));
    expect(getLine(next, 5)).toBe('파이몬: 반가워. #line:a01');
    sameExcept(SRC, next, [5]);
    expect(next.endsWith('===\n')).toBe(true);
  });
  it('안 바꾸면 줄이 똑같다', () => {
    expect(setDialogue('파이몬 :  안녕 #line:a', '파이몬', '안녕')).toBe('파이몬 :  안녕 #line:a');
  });
  it('화자 바꾸기·없애기·넣기', () => {
    expect(setDialogue('파이몬: 안녕. #line:a01', '세레', '안녕.')).toBe('세레: 안녕. #line:a01');
    expect(setDialogue('파이몬: 안녕. #line:a01', undefined, '바람이 분다.')).toBe('바람이 분다. #line:a01');
    expect(setDialogue('해설 한 줄', '파이몬', '이제 말한다')).toBe('파이몬: 이제 말한다');
  });
  it('들여 쓴 줄과 선택지 글', () => {
    expect(setDialogue('    파이몬: 좋아.', '파이몬', '정말 좋아.')).toBe('    파이몬: 정말 좋아.');
    expect(setDialogue('-> 들어간다 <<if $용기 > 1>> #line:o1', undefined, '조심히 들어간다')).toBe('-> 조심히 들어간다 <<if $용기 > 1>> #line:o1');
    expect(setDialogue('\t-> 간다', '파이몬', '같이 간다')).toBe('\t-> 파이몬: 같이 간다');
  });
  it('여러 줄로 친 글은 한 줄로', () => {
    expect(setDialogue('파이몬: 안녕', '파이몬', '첫째\n둘째 ')).toBe('파이몬: 첫째 둘째');
  });
  it('새 대사 줄', () => {
    expect(makeDialogue('    ', '세레', '왔어?')).toBe('    세레: 왔어?');
    expect(makeDialogue('', undefined, '비가 온다.')).toBe('비가 온다.');
  });
});

describe('명령 고치기', () => {
  it('일반 명령만 나눈다', () => {
    expect(splitCommandLine('<<연출 "문 열림">> // 소리도')).toEqual({ indent: '', name: '연출', args: '"문 열림"', tail: ' // 소리도' });
    expect(splitCommandLine('    <<wait 1>> #line:w')!.indent).toBe('    ');
    expect(splitCommandLine('<<if $밤>>')).toBeUndefined();
    expect(splitCommandLine('<<set $a = 1>>')).toBeUndefined();
    expect(splitCommandLine('<<jump 끝>>')).toBeUndefined();
    expect(splitCommandLine('<<wait 1>> 안녕')).toBeUndefined();
  });
  it('이름·인자를 바꾸고 주석은 둔다', () => {
    const next = replaceLine(SRC, 8, setCommand(getLine(SRC, 8)!, '강조', '"문"'));
    expect(getLine(next, 8)).toBe('<<강조 "문">> // 소리도');
    sameExcept(SRC, next, [8]);
    expect(setCommand('<<stop>>', 'wait', '')).toBe('<<wait>>');
    expect(makeCommand('  ', '연출', ' 어둡게 ')).toBe('  <<연출 어둡게>>');
  });
});

describe('넣기와 지우기', () => {
  const file = parseYarn(SRC, 't.yarn');
  const body = file.nodes[0]!.body;
  const lines = lineList(SRC);
  it('문장 마지막 줄: 선택지는 본문까지, 조건은 <<endif>> 까지', () => {
    const opt = body.find((s) => s.kind === 'option')!;
    expect(stmtLastLine(lines, opt)).toBe(10);
    const cond = body.find((s) => s.kind === 'if')!;
    expect(stmtLastLine(lines, cond)).toBe(15);
  });
  it('겹친 조건도 짝을 찾는다', () => {
    const src = 'title: a\n---\n<<if $a>>\n    <<if $b>>\n        x\n    <<endif>>\n<<endif>>\n===\n';
    const s = parseYarn(src, 't').nodes[0]!.body[0] as Stmt;
    expect(stmtLastLine(lineList(src), s)).toBe(7);
  });
  it('줄 사이에 넣으면 그 자리 말고는 그대로', () => {
    const next = insertLines(SRC, 6, [makeDialogue('', '세레', '나도 왔어.')]);
    const a = lineList(SRC); const b = lineList(next);
    expect(b).toEqual([...a.slice(0, 5), '세레: 나도 왔어.', ...a.slice(5)]);
  });
  it('선택지 안(들여쓰기)과 노드 끝(=== 위)에 넣기', () => {
    const unit = indentUnit(SRC);
    expect(unit).toBe('    ');
    const inOpt = insertLines(SRC, 11, [makeDialogue(unit, '파이몬', '가자.')]);
    const f = parseYarn(inOpt, 't');
    const opt = f.nodes[0]!.body.find((s) => s.kind === 'option')!;
    expect(opt.kind === 'option' && opt.body.length).toBe(2);
    const atEnd = insertLines(SRC, 16, ['끝 해설']);
    expect(getLine(atEnd, 16)).toBe('끝 해설');
    expect(getLine(atEnd, 17)).toBe('===');
    expect(parseYarn(atEnd, 't').nodes[0]!.body.at(-1)).toMatchObject({ kind: 'line', text: '끝 해설' });
  });
  it('선택지 묶음·조건 틀', () => {
    const next = insertLines(SRC, 7, [...optionsTemplate(''), ...ifTemplate('', '$a == 1')]);
    const f = parseYarn(next, 't');
    expect(f.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(lineList(next).slice(6, 10)).toEqual(['-> 첫 번째 선택지', '-> 두 번째 선택지', '<<if $a == 1>>', '<<endif>>']);
  });
  it('지우기', () => {
    const next = deleteLines(SRC, 6);
    expect(lineList(next)).toEqual(lineList(SRC).filter((_, i) => i !== 5));
    const opt = deleteLines(SRC, 9, 10);
    expect(lineList(opt)).toEqual(lineList(SRC).filter((_, i) => i !== 8 && i !== 9));
    expect(deleteLines('a\nb', 2)).toBe('a');
    expect(deleteLines('a\nb\n', 2)).toBe('a\n');
  });
  it('들여쓰기 단위: 탭 파일', () => {
    expect(indentUnit('title: a\n---\n-> x\n\ty\n===')).toBe('\t');
    expect(indentUnit('title: a\n---\nx\n===')).toBe('    ');
    expect(indentUnit('-> x\n  y\n    z')).toBe('  ');
  });
});

describe('CRLF·BOM 파일', () => {
  const crlf = '﻿' + SRC.replace(/\n/gu, '\r\n');
  it('고친 줄 말고는 바이트까지 같다', () => {
    const next = replaceLine(crlf, 5, setDialogue(getLine(crlf, 5)!, '세레', '안녕.'));
    expect(next).toBe(crlf.replace('파이몬: 안녕. #line:a01', '세레: 안녕. #line:a01'));
    expect(next.startsWith('﻿// 파일')).toBe(true);
  });
  it('넣은 줄도 CRLF, 지우면 그 줄과 줄바꿈만', () => {
    const ins = insertLines(crlf, 6, ['새 줄']);
    expect(ins).toBe(crlf.replace('해설 한 줄\r\n', '새 줄\r\n해설 한 줄\r\n'));
    const del = deleteLines(crlf, 6);
    expect(del).toBe(crlf.replace('해설 한 줄\r\n', ''));
    expect(getLine(crlf, 1)).toBe('// 파일 머리 주석');
  });
  it('첫 줄 고쳐도 BOM 유지', () => {
    expect(replaceLine('﻿a\r\nb', 1, 'c')).toBe('﻿c\r\nb');
    expect(insertLines('﻿a\r\nb', 1, ['z'])).toBe('﻿z\r\na\r\nb');
  });
});

describe('함정 글자', () => {
  it('찾기', () => {
    expect(lineTraps('9번 방 {$이름}').map((t) => t.kind)).toEqual([]);
    expect(lineTraps('9#번 [방] // 끝 << {').map((t) => t.kind)).toEqual(['hash', 'markup', 'comment', 'command', 'brace']);
    expect(lineTraps('이미 \\# 막음')).toEqual([]);
  });
  it('막기: 변수 자리는 그대로', () => {
    expect(escapeTraps('9#번 [방] {$a} // x')).toBe('9\\#번 \\[방\\] {$a} \\/\\/ x');
    expect(escapeTraps('<<와 }')).toBe('\\<\\<와 \\}');
    const lt = parseYarn(`title: a\n---\n${escapeTraps('9#번 [방] // x <<y')}\n===\n`, 't');
    expect(lt.diagnostics).toEqual([]);
    expect(lt.nodes[0]!.body[0]).toMatchObject({ kind: 'line', tags: [] });
  });
  it('해설의 : 와 화자 이름', () => {
    expect(narrationLooksLikeSpeaker('시간: 밤')).toBe(true);
    expect(narrationLooksLikeSpeaker('밤이다')).toBe(false);
    expect(speakerProblem('파이몬')).toBeUndefined();
    expect(speakerProblem('파이:몬')).toBeDefined();
  });
});

describe('바뀐 줄', () => {
  it('고친 줄·넣은 줄만', () => {
    expect([...changedLines('a\nb\nc', 'a\nB\nc')]).toEqual([2]);
    expect([...changedLines('a\nb\nc', 'a\nx\nb\nc')]).toEqual([2]);
    expect([...changedLines('a\nb\nc', 'a\nc')]).toEqual([]);
    expect([...changedLines('a', 'a')]).toEqual([]);
  });
});
