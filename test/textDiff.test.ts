import { describe, expect, it } from 'vitest';
import { charDiff } from '../web/src/ai/textDiff.js';

const join = (ps: { kind: string; text: string }[], skip: string) => ps.filter((p) => p.kind !== skip).map((p) => p.text).join('');

describe('후보 줄 글자 차이', () => {
  it('앞뒤 글을 그대로 되살린다', () => {
    const a = '파이몬: 후후, 허접하네요. 그래서 더 귀엽고요.';
    const b = '파이몬: 후후, 허접하네요.';
    const d = charDiff(a, b);
    expect(join(d.before, 'add')).toBe(a);
    expect(join(d.after, 'del')).toBe(b);
    expect(d.after.every((p) => p.kind !== 'add')).toBe(true);
    expect(d.before.some((p) => p.kind === 'del' && p.text.includes('귀엽고요'))).toBe(true);
  });
  it('같으면 바뀐 조각이 없다', () => {
    const d = charDiff('같은 줄', '같은 줄');
    expect(d.after).toEqual([{ kind: 'same', text: '같은 줄' }]);
  });
  it('끼어든 한 글자는 바뀐 쪽에 붙인다', () => {
    const d = charDiff('가나다라마', 'X나Y라Z');
    expect(join(d.after, 'del')).toBe('X나Y라Z');
    expect(d.after.filter((p) => p.kind === 'add').length).toBeLessThanOrEqual(1);
  });
});
