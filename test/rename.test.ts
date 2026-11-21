import { describe, expect, it } from 'vitest';
import { checkNodeTitle, planRename, renameInConfig, renameInYarn, similarNames } from '../src/rename.js';

describe('노드 제목 점검', () => {
  it('쓸 수 있는 제목', () => {
    expect(checkNodeTitle('여는_장면')).toBeUndefined();
    expect(checkNodeTitle('판72')).toBeUndefined();
  });
  it('띄어쓰기·숫자 시작·기호·중복을 막는다', () => {
    expect(checkNodeTitle('여는 장면')).toMatch('띄어쓰기');
    expect(checkNodeTitle('72판')).toMatch('숫자');
    expect(checkNodeTitle('판.72')).toMatch('기호');
    expect(checkNodeTitle('')).toMatch('적어');
    expect(checkNodeTitle('판72', ['판72'])).toMatch('이미');
    expect(checkNodeTitle('판72', ['판72'], '판72')).toBeUndefined();
  });
});

const SRC = [
  'title: 판72',
  'tags: 1장',
  '---',
  '<<jump 판72_본밤>>',
  '===',
  '',
  'title: 판72_본밤',
  '---',
  '<<if visited("판72") and visited_count( "판72" ) > 1>>',
  '    <<jump 판72>>',
  '<<endif>>',
  '<<detour   판72 >>',
  '판72 은 대사 속 글자라 바꾸지 않는다',
  'title: 판72',
  '===',
].join('\n');

describe('이름 바꾸기 (글 변환)', () => {
  it('title 줄과 jump·detour·visited·visited_count 만 바꾼다', () => {
    const r = renameInYarn(SRC, '판72', '첫_판');
    const out = r.content.split('\n');
    expect(out[0]).toBe('title: 첫_판');
    expect(out[3]).toBe('<<jump 판72_본밤>>'); // 앞부분만 같은 다른 노드는 그대로
    expect(out[6]).toBe('title: 판72_본밤');
    expect(out[8]).toBe('<<if visited("첫_판") and visited_count( "첫_판" ) > 1>>');
    expect(out[9]).toBe('    <<jump 첫_판>>');
    expect(out[11]).toBe('<<detour   첫_판 >>');
    expect(out[12]).toBe('판72 은 대사 속 글자라 바꾸지 않는다');
    expect(out[13]).toBe('title: 판72'); // 본문 안의 title: 은 머리글이 아니다
    expect(r.changed.map((c) => c.line)).toEqual([1, 9, 10, 12]);
  });
  it('긴 이름을 바꿀 때 짧은 이름은 건드리지 않는다', () => {
    const r = renameInYarn(SRC, '판72_본밤', '본밤');
    expect(r.changed.map((c) => [c.line, c.after])).toEqual([[4, '<<jump 본밤>>'], [7, 'title: 본밤']]);
  });
  it('설정 파일의 시작노드만 바꾼다', () => {
    const cfg = '{\n  "이름": "판72",\n  "시작노드": ["판72", "다른"],\n  "명령": []\n}\n';
    const r = renameInConfig(cfg, '판72', '첫_판');
    expect(r.content).toBe('{\n  "이름": "판72",\n  "시작노드": ["첫_판", "다른"],\n  "명령": []\n}\n');
    expect(r.changed).toEqual([{ line: 3, before: '  "시작노드": ["판72", "다른"],', after: '  "시작노드": ["첫_판", "다른"],' }]);
  });
  it('여러 파일에 걸친 계획: 바뀌는 파일만 담는다', () => {
    const plan = planRename([
      { path: 'a.yarn', content: SRC },
      { path: 'b.yarn', content: 'title: 다른\n---\n<<jump 판72>>\n===\n' },
      { path: 'c.yarn', content: 'title: 셋\n---\n===\n' },
      { path: 'story-studio.json', content: '{"시작노드":["판72"]}' },
    ], '판72', '첫_판');
    expect(plan.files.map((f) => f.path)).toEqual(['a.yarn', 'b.yarn', 'story-studio.json']);
    expect(plan.changes.filter((c) => c.path === 'b.yarn')).toEqual([{ path: 'b.yarn', line: 3, before: '<<jump 판72>>', after: '<<jump 첫_판>>' }]);
    expect(planRename([{ path: 'a.yarn', content: SRC }], '판72', '판72').files).toEqual([]);
  });
});

describe('비슷한 이름', () => {
  it('오타에 가까운 것부터', () => {
    expect(similarNames('판27', ['판72', '판72_본밤', '여는_장면'])[0]).toBe('판72');
    expect(similarNames('본밤', ['판72_본밤', '여는_장면'])).toEqual(['판72_본밤']);
    expect(similarNames('전혀다른이름', ['판72'])).toEqual([]);
  });
});
