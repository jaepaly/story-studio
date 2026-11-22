import { describe, expect, it } from 'vitest';
import { assignLineIds, lineIdsIn } from '../src/export/lineIds.js';

const seq = () => { let s = 12345; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; };

describe('줄 ID 붙이기', () => {
  const src = [
    '// 머리 주석',
    'title: 가',
    '---',
    '파이몬: 안녕 #line:aaaa0001',
    '파이몬: 둘째 줄 // 메모',
    '<<연출 나팔>>',
    '-> 고른다 <<if $x>>',
    '    안드로: 안쪽 #tag',
    '해설 줄',
    '<<jump 가>>',
    '===',
  ].join('\n');

  it('ID 없는 대사·선택지 줄에만 붙이고, 주석·조건·태그 자리를 지킨다', () => {
    const taken = new Set(lineIdsIn(src));
    const r = assignLineIds(src, 'a.yarn', taken, seq());
    const L = r.text.split('\n');
    expect(r.added).toBe(4);
    expect(L[3]).toBe('파이몬: 안녕 #line:aaaa0001');
    expect(L[4]).toMatch(/^파이몬: 둘째 줄 #line:[0-9a-f]{8} \/\/ 메모$/u);
    expect(L[5]).toBe('<<연출 나팔>>');
    expect(L[6]).toMatch(/^-> 고른다 <<if \$x>> #line:[0-9a-f]{8}$/u);
    expect(L[7]).toMatch(/^ {4}안드로: 안쪽 #tag #line:[0-9a-f]{8}$/u);
    expect(L[8]).toMatch(/^해설 줄 #line:[0-9a-f]{8}$/u);
    expect(L[9]).toBe('<<jump 가>>');
    expect(new Set(lineIdsIn(r.text)).size).toBe(5);
  });

  it('두 번 돌려도 더 붙이지 않고, CRLF 를 지킨다', () => {
    const crlf = src.replace(/\n/gu, '\r\n');
    const once = assignLineIds(crlf, 'a.yarn', new Set(lineIdsIn(crlf)));
    expect(once.text.includes('\r\n')).toBe(true);
    expect(once.text.split('\r\n').length).toBe(crlf.split('\r\n').length);
    const twice = assignLineIds(once.text, 'a.yarn', new Set(lineIdsIn(once.text)));
    expect(twice.added).toBe(0);
    expect(twice.text).toBe(once.text);
  });
});
