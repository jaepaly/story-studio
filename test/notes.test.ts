import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newNoteId, nodeRanges, parseNotes, resolveAnchor, serializeNotes, type Note } from '../src/notes.js';
import { applyNoteOp, readNotes } from '../src/notesStore.js';
import { runNotesCommand } from '../src/notesCli.js';
import { loadConfig } from '../src/project.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const YARN = [
  'title: 여는_장면', '---',      // 1, 2
  '파이몬: 어서 와.',             // 3
  '안드로: 늦었군.',              // 4
  '<<jump 둘째>>',                // 5
  '===',                          // 6
  'title: 둘째', '---',           // 7, 8
  '파이몬: 어서 와.',             // 9  (같은 글이 다른 노드에도)
  '===',                          // 10
].join('\n');

function project(files: Record<string, string>, config: object = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-notes-'));
  dirs.push(root);
  fs.writeFileSync(path.join(root, 'story-studio.json'), JSON.stringify({ 이름: '시험', 대사: ['대사'], ...config }));
  for (const [p, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), src);
  }
  return root;
}

const base: Note = {
  id: 'mabcd', file: '대사/a.yarn', node: '여는_장면', line: 3, anchor: '파이몬: 어서 와.',
  text: '어투를 더 거칠게.', status: '열림', createdAt: '2026-11-21 10:00', replies: [],
};

describe('줄 다시 찾기', () => {
  const ranges = nodeRanges(YARN, 'a.yarn');

  it('노드 범위를 읽는다', () => {
    expect(ranges).toEqual([{ title: '여는_장면', from: 3, to: 5 }, { title: '둘째', from: 9, to: 9 }]);
  });

  it('그대로면 ok, 위에 줄이 늘면 같은 노드 안에서 옮겨 간 줄을 찾는다', () => {
    expect(resolveAnchor(base, YARN, ranges)).toMatchObject({ state: 'ok', line: 3 });
    const moved = YARN.replace('파이몬: 어서 와.\n안드로', '연출 줄\n\n파이몬: 어서 와.\n안드로');
    const r = resolveAnchor(base, moved, nodeRanges(moved, 'a.yarn'));
    // 둘째 노드의 같은 글(11줄)이 아니라 여는_장면 안의 줄
    expect(r).toMatchObject({ state: 'moved', line: 5, current: '파이몬: 어서 와.' });
  });

  it('글이 고쳐졌으면 가장 비슷한 줄을 changed 로 보인다', () => {
    const edited = YARN.replace('파이몬: 어서 와.', '파이몬: 어서 와라, 꼬맹이.');
    const r = resolveAnchor(base, edited, nodeRanges(edited, 'a.yarn'));
    expect(r).toMatchObject({ state: 'changed', line: 3, current: '파이몬: 어서 와라, 꼬맹이.' });
  });

  it('비슷한 줄도 없으면 위치 잃음, 가까운 줄을 보인다', () => {
    const gone = YARN.replace('파이몬: 어서 와.\n', '');
    const r = resolveAnchor({ ...base, anchor: '파이몬: 어서 와.' }, gone, nodeRanges(gone, 'a.yarn'));
    expect(r.state).toBe('lost');
    expect(r.line).toBe(3);
  });

  it('노드 이름이 바뀌면 파일 전체에서 찾는다, 파일이 없으면 lost', () => {
    const renamed = YARN.replace('title: 여는_장면', 'title: 첫_장면');
    expect(resolveAnchor({ ...base, anchor: '안드로: 늦었군.', line: 4 }, renamed, nodeRanges(renamed, 'a.yarn'))).toMatchObject({ state: 'ok', line: 4 });
    expect(resolveAnchor(base, undefined)).toMatchObject({ state: 'lost', missingFile: true });
  });

  it('md 파일은 노드 없이 파일 전체에서 찾는다', () => {
    const md = '---\n이름: 파이몬\n---\n\n말투: 반말\n';
    expect(resolveAnchor({ node: undefined, line: 2, anchor: '말투: 반말' }, md)).toMatchObject({ state: 'moved', line: 5 });
  });
});

describe('메모 파일', () => {
  it('쓰고 다시 읽으면 같다(여러 줄 메모, 여러 줄 답, 쓴 사람 없음)', () => {
    const notes: Note[] = [
      { ...base, author: '사용자', text: '어투를 더 거칠게.\n\n## 이건 제목이 아니라 메모 글\n> 인용처럼 보이는 줄', replies: [
        { author: '에이전트', at: '2026-11-21 10:05', text: '"어서 와" → "왔냐"\n\n둘째 줄' },
        { at: '2026-11-21 10:06', text: '확인' },
      ] },
      { ...base, id: 'mxyz2', node: undefined, file: '인물/파이몬.md', status: '반영됨', anchor: '- 원문: [가짜]' },
    ];
    const text = serializeNotes(notes);
    expect(text).toContain('## mabcd [열림]');
    expect(text).toContain('- 답 [에이전트 2026-11-21 10:05] "어서 와" → "왔냐"');
    const back = parseNotes(text);
    expect(back.errors).toEqual([]);
    expect(back.notes).toEqual(notes);
    expect(parseNotes(text.replace(/\n/gu, '\r\n')).notes).toEqual(notes);
  });

  it('모양이 어긋난 줄은 줄 번호와 함께 알린다', () => {
    const bad = '# 메모\n\n## mabcd [열림]\n- 파일: a.yarn\n- 줄: 셋\n- 원문: x\n- 만든 때: t\n아무 글\n## 뭐지\n';
    const { errors } = parseNotes(bad);
    expect(errors.map((e) => e.line)).toEqual([5, 8, 9, 3]);
  });

  it('id 는 겹치지 않는다', () => {
    let k = 0;
    const seq = [0, 0, 0, 0, 0, 0, 0, 0, 0.5];
    const rand = () => seq[Math.min(k++, seq.length - 1)]!;
    const first = newNoteId([], () => 0);
    expect(first).toBe('maaaa');
    expect(newNoteId([first], rand)).not.toBe(first);
  });
});

describe('저장과 명령줄', () => {
  it('추가 → 에이전트 답·반영 → 줄이 고쳐지면 전후를 보인다', () => {
    const root = project({ '대사/a.yarn': YARN });
    const cfg = loadConfig(root);
    const added = applyNoteOp(root, cfg, { op: 'add', file: '대사/a.yarn', line: 3, text: '더 거칠게', author: '사용자' });
    expect(added.notes[0]).toMatchObject({ node: '여는_장면', anchor: '파이몬: 어서 와.', status: '열림' });
    expect(fs.existsSync(path.join(root, '메모.md'))).toBe(true);

    const out: string[] = [];
    expect(runNotesCommand(root, cfg, [], (s) => out.push(s))).toBe(0);
    const listed = out.join('\n');
    expect(listed).toContain(`[${added.id}] 대사/a.yarn:3  노드 여는_장면`);
    expect(listed).toContain('줄: 파이몬: 어서 와.');
    expect(listed).toContain('메모: 더 거칠게');

    // 에이전트가 파일을 고치고 답·반영
    fs.writeFileSync(path.join(root, '대사/a.yarn'), YARN.replace('파이몬: 어서 와.', '연출 줄\n파이몬: 어서 와라, 꼬맹이.'));
    expect(runNotesCommand(root, cfg, ['반영', added.id.slice(0, 3), '반말로', '바꿈'], () => {})).toBe(0);
    const after = readNotes(root, cfg).notes[0]!;
    expect(after.status).toBe('반영됨');
    expect(after.replies).toEqual([{ author: '에이전트', at: expect.any(String), text: '반말로 바꿈' }]);
    expect(after.resolved).toMatchObject({ state: 'changed', line: 4, current: '파이몬: 어서 와라, 꼬맹이.' });
    expect(after.anchor).toBe('파이몬: 어서 와.'); // 전(원문)은 남는다
    expect(after.line).toBe(4); // 줄 번호는 지금 위치로

    // 열린 것만 보이므로 이제 없다
    const out2: string[] = [];
    runNotesCommand(root, cfg, [], (s) => out2.push(s));
    expect(out2[0]).toContain('열린 메모 0개');

    // 다시 열면 지금 줄이 새 기준
    runNotesCommand(root, cfg, ['열기', added.id], () => {});
    expect(readNotes(root, cfg).notes[0]).toMatchObject({ status: '열림', anchor: '파이몬: 어서 와라, 꼬맹이.', resolved: { state: 'ok' } });
  });

  it('답 명령, 없는 id, 설정한 경로, 프로젝트 밖 경로', () => {
    const root = project({ '대사/a.yarn': YARN }, { 메모: 'docs/수정요청.md' });
    const cfg = loadConfig(root);
    const { id } = applyNoteOp(root, cfg, { op: 'add', file: '대사/a.yarn', line: 4, text: 'x' });
    expect(fs.existsSync(path.join(root, 'docs/수정요청.md'))).toBe(true);
    expect(runNotesCommand(root, cfg, ['reply', id, '봤음'], () => {})).toBe(0);
    expect(readNotes(root, cfg).notes[0]!.replies[0]!.text).toBe('봤음');
    const errs: string[] = [];
    expect(runNotesCommand(root, cfg, ['done', 'mzzzz'], () => {}, (s) => errs.push(s))).toBe(1);
    expect(errs[0]).toContain('없습니다');
    expect(() => applyNoteOp(root, cfg, { op: 'add', file: '../x.yarn', line: 1, text: 'x' })).toThrow(/밖/u);
    expect(() => applyNoteOp(root, { ...cfg, 메모: '.story-studio/m.md' }, { op: 'add', file: '대사/a.yarn', line: 1, text: 'x' })).toThrow(/다룰 수 없는/u);
  });

  it('같은 메모가 그사이 바뀌었으면 409, 다른 메모가 바뀐 것은 합친다, 깨진 파일은 덮어쓰지 않는다', () => {
    const root = project({ '대사/a.yarn': YARN });
    const cfg = loadConfig(root);
    const a = applyNoteOp(root, cfg, { op: 'add', file: '대사/a.yarn', line: 3, text: '하나' });
    const b = applyNoteOp(root, cfg, { op: 'add', file: '대사/a.yarn', line: 4, text: '둘' });
    const revA = b.notes.find((n) => n.id === a.id)!.rev;
    applyNoteOp(root, cfg, { op: 'reply', id: a.id, text: '에이전트 답', author: '에이전트' }); // 바깥에서 a 가 바뀜
    expect(() => applyNoteOp(root, cfg, { op: 'status', id: a.id, status: '닫힘', rev: revA })).toThrow(/바뀌었습니다/u);
    const revB = b.notes.find((n) => n.id === b.id)!.rev;
    expect(applyNoteOp(root, cfg, { op: 'status', id: b.id, status: '닫힘', rev: revB }).notes.map((n) => n.status)).toEqual(['열림', '닫힘']);

    const file = path.join(root, '메모.md');
    const broken = fs.readFileSync(file, 'utf8') + '\n알 수 없는 줄\n';
    fs.writeFileSync(file, broken);
    expect(() => applyNoteOp(root, cfg, { op: 'delete', id: a.id })).toThrow(/덮어쓰지 않았습니다/u);
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);
  });
});
