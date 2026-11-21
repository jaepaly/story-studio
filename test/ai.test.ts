import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { applyNoteOp, readNotes } from '../src/notesStore.js';
import { loadConfig, loadProject } from '../src/project.js';
import { saveVersion } from '../src/versions.js';
import { missingFlags } from '../src/ai/agents.js';
import { buildContext } from '../src/ai/context.js';
import { applyLine, candidateWarnings, composeLine, computeChanges, EditError, revertFromVersion, snapshotEditable, splitLine } from '../src/ai/edit.js';
import { findOrcaRepo, orcaLaunchArgs, orcaRepoAddArgs, shortPrompt, terminalLaunch, writeHandoffFile } from '../src/ai/handoff.js';
import { BIN_PATH, copyPrompt, handoffPrompt, suggestSystemPrompt, suggestUserPrompt, taskSystemPrompt, taskUserPrompt } from '../src/ai/prompts.js';
import {
  _resetJobs, cancelJob, claudeStreamStep, claudeSuggestArgs, claudeTaskArgs, codexArgs, codexStreamStep, getJob,
  parseClaudeJson, parseCodexOutput, runnerDeps, startJob, subscribeJob, toSuggestions,
} from '../src/ai/runner.js';
import { startServer } from '../src/server.js';
import type { Job } from '../src/ai/types.js';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const YARN = [
  'title: 여는_장면',
  '---',
  '안드로말리우스: 적발. 피의자 73번. #line:a01',
  '파이몬: 어머, 그 재판은 제가 가져갈게요. #line:a02',
  '-> 파이몬: 같이 가요. #line:a03',
  '    파이몬: 좋아요.',
  '<<jump 판72>>',
  '===',
  '',
  'title: 판72',
  '---',
  '파이몬: 첫 판이니 글은 제가 채워 두었어요. #line:b01',
  '안드로말리우스: 규칙이라서다.',
  '===',
  '',
].join('\n');

function makeProject(yarn = YARN): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-ai-'));
  dirs.push(root);
  fs.mkdirSync(path.join(root, 'dialogue'));
  fs.mkdirSync(path.join(root, '인물'));
  fs.writeFileSync(path.join(root, 'story-studio.json'), JSON.stringify({ 이름: '시험', 대사: ['dialogue'], 인물: '인물', 태그: ['line:'] }));
  fs.writeFileSync(path.join(root, 'dialogue', '1장.yarn'), yarn);
  fs.writeFileSync(path.join(root, '인물', '파이몬.md'), '---\n이름: 파이몬\n별칭: [9번 왕]\n금지: [습니다]\n금지정규식: []\n---\n장난스러운 존댓말을 쓴다.\n');
  return root;
}

function addNote(root: string, line: number, text: string): string {
  return applyNoteOp(root, loadConfig(root), { op: 'add', file: 'dialogue/1장.yarn', line, text, author: '사용자' }).id;
}

describe('맥락 만들기', () => {
  it('노드 전체·메모 줄 표시·화자 카드, 위치 잃은 메모는 뺀다', () => {
    const root = makeProject();
    const a = addNote(root, 4, '더 거만하게');
    const b = addNote(root, 13, '더 딱딱하게');
    // b 의 줄을 통째로 바꿔 위치를 잃게 한다
    const f = path.join(root, 'dialogue', '1장.yarn');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('안드로말리우스: 규칙이라서다.', '<<wait 1>>'));
    // 위에 줄을 하나 넣어도 a 는 지금 줄(5)을 찾는다
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('---\n안드로', '---\n<<연출 나팔>>\n안드로'));
    const ctx = buildContext(root, [a, b]);
    expect(ctx.items).toHaveLength(1);
    expect(ctx.items[0]).toMatchObject({ line: 5, node: '여는_장면', speaker: '파이몬', original: '파이몬: 어머, 그 재판은 제가 가져갈게요. #line:a02' });
    expect(ctx.items[0]!.character?.이름).toBe('파이몬');
    expect(ctx.skipped).toEqual([expect.objectContaining({ noteId: b, reason: expect.stringContaining('위치 잃음') })]);
    expect(ctx.blocks[0]!.numbered).toContain(`▶ 메모 ${a} 5| 파이몬: 어머`);
    expect(ctx.blocks[0]!.numbered).toContain('1| title: 여는_장면');
    expect(ctx.blocks[0]!.numbered).not.toContain('판72\n');
    expect(ctx.cards[0]!.text).toContain('금지: [습니다]');
    expect(ctx.cards[0]!.text).toContain('장난스러운 존댓말');
  });
});

describe('지시문', () => {
  it('제안·맡기기·복사용', () => {
    const root = makeProject();
    const a = addNote(root, 4, '더 거만하게');
    const ctx = buildContext(root, [a]);
    const sys = suggestSystemPrompt();
    expect(sys).toContain('후보 2~3개');
    expect(sys).toContain('#line:');
    expect(sys).toContain('<<명령>>');
    const user = suggestUserPrompt(ctx, '더 짧게');
    expect(user).toContain(`### 메모 ${a}`);
    expect(user).toContain('덧붙이는 요청: 더 짧게');
    expect(user).toContain('파이몬: "습니다" 은 쓰지 않는다.');
    expect(user).toContain('▶ 메모');
    expect(taskSystemPrompt()).toContain('메모와 관계없는 줄은 고치지 않는다');
    expect(taskUserPrompt(ctx)).toContain('"replies"');
    const copy = copyPrompt(ctx);
    expect(copy).toContain(`node "${BIN_PATH}" 메모 "${root}" 반영 ${a} "무엇을 바꿨는지"`);
    expect(path.isAbsolute(BIN_PATH)).toBe(true);
    expect(fs.existsSync(BIN_PATH)).toBe(true);
    const job = { id: 'j1', kind: 'suggest', agent: 'claude', root, noteIds: [a], state: 'done', startedAt: '', events: [],
      suggestions: [{ noteId: a, file: 'dialogue/1장.yarn', line: 4, original: 'x', candidates: [{ text: '파이몬: 내가 가져가지.', why: '거만하게', warnings: [] }] }] } as Job;
    expect(handoffPrompt(ctx, job)).toContain('후보 1: 파이몬: 내가 가져가지.');
  });
});

describe('결과 읽기', () => {
  it('claude json · stream-json', () => {
    const out = parseClaudeJson(JSON.stringify({ type: 'result', is_error: false, session_id: 's1', total_cost_usd: 0.006, structured_output: { suggestions: [] }, usage: { input_tokens: 2, cache_creation_input_tokens: 1150, output_tokens: 60 } }));
    expect(out).toMatchObject({ isError: false, sessionId: 's1', costUsd: 0.006, structured: { suggestions: [] }, usage: '입력 1152 · 출력 60 토큰' });
    expect(parseClaudeJson('엉망').isError).toBe(true);
    expect(parseClaudeJson(JSON.stringify({ type: 'result', is_error: true, result: '한도 초과' }))).toMatchObject({ isError: true, error: '한도 초과' });

    const root = makeProject();
    expect(claudeStreamStep(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's2' }))).toMatchObject({ sessionId: 's2' });
    const read = claudeStreamStep(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: path.join(root, 'dialogue', '1장.yarn') } }] } }), root);
    expect(read.info).toEqual(['1장.yarn 읽는 중']);
    const edit = claudeStreamStep(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: path.join(root, 'dialogue', '1장.yarn'), old_string: '규칙이라서다.' } }] } }), root);
    expect(edit.info).toEqual(['1장.yarn · 판72 고치는 중']);
    const fin = claudeStreamStep(JSON.stringify({ type: 'result', is_error: false, session_id: 's2', structured_output: { replies: [] } }));
    expect(fin.final).toMatchObject({ isError: false, structured: { replies: [] } });
    expect(claudeStreamStep('not json')).toEqual({});
  });

  it('codex --json', () => {
    const lines = [
      { type: 'thread.started', thread_id: 't1' },
      { type: 'item.completed', item: { id: 'i0', type: 'error', message: '설정 경고' } },
      { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '{"suggestions":[]}' } },
      { type: 'turn.completed', usage: { input_tokens: 24334, cached_input_tokens: 0, output_tokens: 17 } },
    ].map((x) => JSON.stringify(x)).join('\n');
    expect(parseCodexOutput(lines)).toMatchObject({ isError: false, sessionId: 't1', structured: { suggestions: [] }, usage: expect.stringContaining('24334') });
    expect(parseCodexOutput(JSON.stringify({ type: 'turn.failed', error: { message: '끊김' } }))).toMatchObject({ isError: true, error: '끊김' });
    expect(codexStreamStep(JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'C:/x/dialogue/1장.yarn', kind: 'update' }] } })).info).toEqual(['1장.yarn 고침']);
  });

  it('후보 → Suggestion, 미리 점검', () => {
    const root = makeProject();
    const a = addNote(root, 4, '더 거만하게');
    const ctx = buildContext(root, [a]);
    const s = toSuggestions(ctx, { suggestions: [{ noteId: a, comment: '', candidates: [
      { text: '파이몬: 그 재판은 제가 맡겠습니다.', why: '정중' },
      { text: '파이몬: 내 거야 #1', why: '짧게' },
      { text: '안드로말리우스: [강조]내 것이다', why: '화자 바꿈' },
      { text: '  ', why: '빈 후보' },
    ] }, { noteId: 'm없는거', candidates: [], comment: '' }] });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ noteId: a, line: 4, original: '파이몬: 어머, 그 재판은 제가 가져갈게요. #line:a02' });
    expect(s[0]!.candidates).toHaveLength(3);
    expect(s[0]!.candidates[0]!.warnings).toEqual([expect.stringContaining('금지 표현 "습니다"')]);
    expect(s[0]!.candidates[1]!.warnings.join()).toContain('태그');
    expect(s[0]!.candidates[2]!.warnings.join()).toMatch(/화자가 "파이몬" 에서 "안드로말리우스"/u);
    expect(s[0]!.candidates[2]!.warnings.join()).toContain('마크업');
    expect(s[0]!.comment).toBeUndefined();
    expect(toSuggestions(ctx, {})[0]!.comment).toContain('답하지 않았습니다');
    expect(candidateWarnings(loadProject(root), '파이몬: {$이름} 왔네요', '파이몬: 왔네요')).toEqual([expect.stringContaining('중괄호')]);
  });
});

describe('후보 넣기(apply)', () => {
  it('줄 모양 나누기·합치기', () => {
    expect(splitLine('    -> 파이몬: 같이 가요. <<if $a>> #line:a03 #연출 // 주석')).toEqual({ indent: '    ', marker: '-> ', body: '파이몬: 같이 가요.', cond: '<<if $a>>', tags: '#line:a03 #연출', comment: '// 주석' });
    expect(splitLine('파이몬: 1\\#번 {$x} 이야').body).toBe('파이몬: 1\\#번 {$x} 이야');
    expect(splitLine('파이몬: 오늘 #1 이야')).toMatchObject({ body: '파이몬: 오늘 #1 이야', tags: '' });
    expect(composeLine('    -> 파이몬: 같이 가요. <<if $a>> #line:a03', '파이몬: 함께해요. #line:zzz')).toBe('    -> 파이몬: 함께해요. <<if $a>> #line:a03');
    expect(composeLine('파이몬: 어서 와.', '파이몬: 왔구나.')).toBe('파이몬: 왔구나.');
  });

  it('태그·들여쓰기·CRLF 유지, 달라졌으면 409', () => {
    const root = makeProject(YARN.replace(/\n/gu, '\r\n'));
    const abs = path.join(root, 'dialogue', '1장.yarn');
    const r = applyLine(abs, 6, '파이몬: 좋아요.', '파이몬: 좋지요.');
    const after = fs.readFileSync(abs, 'utf8');
    expect(after.split('\r\n')[5]).toBe('    파이몬: 좋지요.');
    expect(after.includes('\r\n') && !/[^\r]\n/u.test(after)).toBe(true);
    expect(r.hash).toMatch(/^[0-9a-f]{40}$/u);
    applyLine(abs, 4, '파이몬: 어머, 그 재판은 제가 가져갈게요. #line:a02', '파이몬: 그 재판, 내가 가져가지.');
    expect(fs.readFileSync(abs, 'utf8').split('\r\n')[3]).toBe('파이몬: 그 재판, 내가 가져가지. #line:a02');
    expect(() => applyLine(abs, 4, '파이몬: 어머, 그 재판은 제가 가져갈게요. #line:a02', 'x')).toThrow(EditError);
    try { applyLine(abs, 4, '없는 줄', 'x'); } catch (e) { expect((e as EditError).status).toBe(409); }
    // 줄 번호가 밀렸어도 같은 글이 딱 한 줄이면 그 줄을 고친다
    fs.writeFileSync(abs, '// 머리\r\n' + fs.readFileSync(abs, 'utf8'));
    expect(applyLine(abs, 12, '파이몬: 첫 판이니 글은 제가 채워 두었어요. #line:b01', '파이몬: 첫 판이니 채워 뒀어요.').line).toBe(13);
    expect(() => applyLine(abs, 13, '파이몬: 첫 판이니 채워 뒀어요. #line:b01', '두 줄\n후보')).toThrow(/한 줄/u);
  });

  it('API: 파일 저장 + 메모에 사용자 답 + 반영됨', async () => {
    const root = makeProject();
    const a = addNote(root, 4, '더 거만하게');
    const s = await startServer(4790);
    try {
      const H = { 'X-Story-Studio': '1', 'Content-Type': 'application/json' };
      const post = (p: string, body: object) => fetch(`http://127.0.0.1:${s.port}${p}`, { method: 'POST', headers: H, body: JSON.stringify(body) });
      const ok = await post('/api/ai/apply', { root, noteId: a, file: 'dialogue/1장.yarn', line: 4, original: '파이몬: 어머, 그 재판은 제가 가져갈게요. #line:a02', text: '파이몬: 내가 가져가지.' });
      expect(ok.status).toBe(200);
      const file = await (await fetch(`http://127.0.0.1:${s.port}/api/file?${new URLSearchParams({ root, path: 'dialogue/1장.yarn' })}`, { headers: H })).json();
      expect((await ok.json()).hash).toBe(file.hash);
      const n = readNotes(root, loadConfig(root)).notes[0]!;
      expect(n.status).toBe('반영됨');
      expect(n.replies[0]).toMatchObject({ author: '사용자', text: '후보로 고침: 파이몬: 내가 가져가지. #line:a02' });
      const again = await post('/api/ai/apply', { root, noteId: a, file: 'dialogue/1장.yarn', line: 4, original: '파이몬: 어머, 그 재판은 제가 가져갈게요. #line:a02', text: 'x' });
      expect(again.status).toBe(409);
      expect((await post('/api/ai/apply', { root, file: '../밖.yarn', line: 1, original: '', text: 'x' })).status).toBe(403);
      expect((await post('/api/ai/apply', { root, file: 'story-studio.json', line: 1, original: 'zz', text: 'x' })).status).toBe(409);
      const pr = await (await post('/api/ai/prompt', { root, noteIds: [a] })).json();
      expect(pr.prompt).toContain(`반영 ${a}`);
      const noHeader = await fetch(`http://127.0.0.1:${s.port}/api/ai/status`);
      expect(noHeader.status).toBe(403);
    } finally { s.close(); }
  });
});

describe('되살리기(revert)', () => {
  it('노드 하나만 판에서 되살리고 다른 노드는 둔다', () => {
    const root = makeProject();
    const p = loadProject(root);
    const v = saveVersion(p, 'AI 맡기기 전 10:00');
    const abs = path.join(root, 'dialogue', '1장.yarn');
    fs.writeFileSync(abs, fs.readFileSync(abs, 'utf8').replace('적발. 피의자 73번.', '바꿈1').replace('규칙이라서다.', '바꿈2\n파이몬: 새 줄'));
    revertFromVersion(p, abs, 'dialogue/1장.yarn', v.id, '판72');
    const t = fs.readFileSync(abs, 'utf8');
    expect(t).toContain('바꿈1');
    expect(t).toContain('안드로말리우스: 규칙이라서다.\n===');
    expect(t).not.toContain('새 줄');
    revertFromVersion(p, abs, 'dialogue/1장.yarn', v.id);
    expect(fs.readFileSync(abs, 'utf8')).toBe(YARN);
    expect(() => revertFromVersion(p, abs, 'dialogue/1장.yarn', v.id, '없는노드')).toThrow(/없습니다/u);
    expect(() => revertFromVersion(p, abs, 'dialogue/없음.yarn', v.id)).toThrow(EditError);
    // 지금 파일에서 노드를 지웠으면 끝에 붙인다
    fs.writeFileSync(abs, YARN.split('title: 판72')[0]!);
    revertFromVersion(p, abs, 'dialogue/1장.yarn', v.id, '판72');
    expect(fs.readFileSync(abs, 'utf8')).toContain('title: 판72\n---\n파이몬: 첫 판이니');
  });
});

describe('맡기기 뒤 바뀐 곳', () => {
  it('메모 줄·바로 앞뒤 넣기는 안, 다른 곳·다른 파일은 밖', () => {
    const before = new Map([['a.yarn', 'l1\nl2\nl3\nl4\nl5'], ['b.md', 'x'], ['c.yarn', 'same']]);
    const after = new Map([['a.yarn', 'l1\nL2\n새줄\nl3\nl4\n덧붙임\nl5'], ['b.md', 'y'], ['c.yarn', 'same'], ['d.yarn', '새 파일']]);
    const r = computeChanges(before, after, new Map([['a.yarn', new Set([2])]]));
    expect(r.changedFiles).toEqual(['a.yarn', 'b.md', 'd.yarn']);
    expect(r.outsideNotes).toEqual([
      { file: 'a.yarn', line: 6, text: '+ 덧붙임' },
      { file: 'b.md', line: 1, text: '- x' },
      { file: 'b.md', line: 1, text: '+ y' },
      { file: 'd.yarn', line: 1, text: '+ 새 파일' },
    ]);
    // 메모 줄 바로 뒤에 넣은 묶음(분기 추가)은 안으로 본다
    const r2 = computeChanges(new Map([['a.yarn', 'l1\nl2\nl3']]), new Map([['a.yarn', 'l1\nl2\n분기1\n분기2\nl3']]), new Map([['a.yarn', new Set([2])]]));
    expect(r2.outsideNotes).toEqual([]);
  });

  it('snapshotEditable 은 .story-studio·.git 을 뺀다', () => {
    const root = makeProject();
    fs.mkdirSync(path.join(root, '.story-studio'), { recursive: true });
    fs.writeFileSync(path.join(root, '.story-studio', 'x.json'), '{}');
    fs.writeFileSync(path.join(root, 'a.png'), 'x');
    expect([...snapshotEditable(root).keys()].sort()).toEqual(['dialogue/1장.yarn', 'story-studio.json', '인물/파이몬.md']);
  });
});

describe('명령 조립', () => {
  it('claude·codex 인자', () => {
    const a = claudeSuggestArgs({ systemPromptFile: 'C:/t/s.txt', schema: { type: 'object' }, model: 'sonnet' });
    expect(a).toEqual(['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', '',
      '--system-prompt-file', 'C:/t/s.txt', '--json-schema', '{"type":"object"}', '--model', 'sonnet']);
    expect(claudeSuggestArgs({ systemPromptFile: 's', schema: {}, model: 'opus', resume: 'abc' }).slice(-2)).toEqual(['--resume', 'abc']);
    const t = claudeTaskArgs({ systemPromptFile: 's', schema: {}, model: 'sonnet' });
    expect(t).toEqual(expect.arrayContaining(['stream-json', '--verbose', '--permission-mode', 'acceptEdits', 'Read,Edit,Write,Glob,Grep']));
    expect(t.join(' ')).not.toContain('Bash');
    expect(codexArgs({ root: 'C:/p', schemaFile: 'C:/t/s.json', sandbox: 'read-only' })).toEqual(['exec', '-s', 'read-only', '--ignore-user-config', '-c', 'windows.sandbox="unelevated"',
      '--skip-git-repo-check', '-C', 'C:/p', '--output-schema', 'C:/t/s.json', '--json', '-']);
    const r = codexArgs({ root: 'C:/p', schemaFile: 's', sandbox: 'workspace-write', model: 'gpt-x', resume: 't1' });
    expect(r.slice(r.indexOf('resume'))).toEqual(['resume', '--output-schema', 's', '--json', 't1', '-']);
    expect(r).toEqual(expect.arrayContaining(['-m', 'gpt-x', 'workspace-write']));
    expect(missingFlags('codex', '--output-schema --json --sandbox --skip-git-repo-check --cd')).toEqual(['--ignore-user-config']);
  });

  it('handoff: Orca 등록 확인·띄우기·새 창', () => {
    const repos = [{ path: 'C:\\Users\\me\\games' }, { path: 'C:/Users/me/games/Game2' }];
    expect(findOrcaRepo(repos, 'C:\\Users\\me\\games\\Game2\\')?.path).toBe('C:/Users/me/games/Game2');
    expect(findOrcaRepo(repos, 'C:\\Users\\me\\games\\Other')?.path).toBe('C:\\Users\\me\\games');
    expect(findOrcaRepo(repos, 'C:\\Users\\me\\gamesX')).toBeUndefined();
    const root = makeProject();
    expect(orcaRepoAddArgs(root)).toEqual(['repo', 'add', '--path', root, '--kind', 'folder', '--json']);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-ho-'));
    dirs.push(dir);
    const file = writeHandoffFile('지시문 "따옴표" & 기호', dir);
    expect(fs.readFileSync(file, 'utf8')).toBe('지시문 "따옴표" & 기호');
    const short = shortPrompt(file);
    expect(orcaLaunchArgs('claude', 'C:/p', short)).toEqual(['agent', 'launch', '--agent', 'claude', '--worktree', 'path:C:/p', '--prompt', short, '--focus', '--json']);
    expect(terminalLaunch('codex', 'C:\\p q', short, 'C:\\wt.exe')).toEqual({ file: 'C:\\wt.exe', args: ['-d', 'C:\\p q', 'codex', short], verbatim: false });
    const c = terminalLaunch('claude', 'C:\\p q', short, undefined);
    expect(c.verbatim).toBe(true);
    expect(c.args[0]).toBe(`/d /c start "" /D "C:\\p q" cmd /k claude "${short}"`);
    expect(() => terminalLaunch('claude', 'C:\\a&b', short, undefined)).toThrow();
  });
});

// ---- 가짜 claude 로 작업 흐름 전체 ----
function fakeAgent(script: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-fake-'));
  dirs.push(dir);
  const f = path.join(dir, 'fake.mjs');
  fs.writeFileSync(f, script);
  return f;
}

function waitEnd(id: string): Promise<Job> {
  return new Promise((resolve) => {
    if (getJob(id).state !== 'running') { resolve(getJob(id)); return; }
    subscribeJob(id, (e) => { if (!e) resolve(getJob(id)); });
  });
}

describe('작업 흐름(가짜 에이전트)', () => {
  const orig = runnerDeps.resolve;
  beforeEach(() => { _resetJobs(); runnerDeps.resolve = orig; });

  it('제안 받기: stdin 한글 그대로, 후보 받기, 같은 프로젝트 두 번째는 409', async () => {
    const root = makeProject();
    const a = addNote(root, 4, '더 거만하게');
    const script = fakeAgent(`
      let s = ''; process.stdin.setEncoding('utf8');
      process.stdin.on('data', (d) => s += d).on('end', () => {
        const id = /### 메모 (\\S+)/u.exec(s)[1];
        const ok = s.includes('더 거만하게') && process.argv.includes('--system-prompt-file');
        setTimeout(() => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, session_id: 'sess-1', total_cost_usd: 0.006,
          structured_output: { suggestions: [{ noteId: id, comment: '', candidates: [{ text: ok ? '파이몬: 내가 가져가지.' : '깨짐', why: '거만하게' }] }] } })), 150);
      });`);
    runnerDeps.resolve = () => ({ file: process.execPath, prefix: [script] });
    const job = startJob('suggest', { root, agent: 'claude', noteIds: [a] });
    expect(() => startJob('task', { root, agent: 'claude', noteIds: [a] })).toThrow(/이미 돌고/u);
    const done = await waitEnd(job.id);
    expect(done.state).toBe('done');
    expect(done.sessionId).toBe('sess-1');
    expect(done.suggestions![0]!.candidates[0]).toMatchObject({ text: '파이몬: 내가 가져가지.', warnings: [] });
    expect(done.events.some((e) => e.text.includes('$0.0060'))).toBe(true);
    // 이어 묻기는 세션 id 를 --resume 으로
    const script2 = fakeAgent(`process.stdout.write(JSON.stringify({ type: 'result', is_error: false, session_id: 'sess-1', structured_output: { suggestions: [] }, extra: process.argv.slice(-2) }));`);
    runnerDeps.resolve = () => ({ file: process.execPath, prefix: [script2] });
    const j2 = await waitEnd(startJob('suggest', { root, agent: 'claude', noteIds: [a], resumeJob: job.id }).id);
    expect(j2.events.find((e) => e.level === 'raw')!.text).toContain('"--resume","sess-1"');
    expect(() => startJob('suggest', { root, agent: 'codex', noteIds: [a], resumeJob: job.id })).toThrow(/다른 에이전트/u);
  });

  it('맡기기: 판 저장, 파일 고침, 바뀐 곳·메모 답', async () => {
    const root = makeProject();
    const a = addNote(root, 4, '더 거만하게');
    const script = fakeAgent(`
      import fs from 'node:fs';
      const f = 'dialogue/1장.yarn';
      process.stdin.resume(); process.stdin.on('end', () => {
        const log = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
        log({ type: 'system', subtype: 'init', session_id: 'st-1' });
        log({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: process.cwd() + '/' + f, old_string: '그 재판은', new_string: '그 재판, 내가' } }] } });
        let t = fs.readFileSync(f, 'utf8').replace('어머, 그 재판은 제가 가져갈게요.', '그 재판, 내가 가져가지.').replace('규칙이라서다.', '규칙이다.');
        fs.writeFileSync(f, t);
        log({ type: 'result', is_error: false, session_id: 'st-1', structured_output: { replies: [{ noteId: ${JSON.stringify(a)}, text: '거만한 말투로 바꿈' }, { noteId: 'm남의것', text: 'x' }] } });
      });`);
    runnerDeps.resolve = () => ({ file: process.execPath, prefix: [script] });
    const done = await waitEnd(startJob('task', { root, agent: 'claude', noteIds: [a] }).id);
    expect(done.error).toBeUndefined();
    expect(done.state).toBe('done');
    // 노드 이름은 파일이 동시에 고쳐지는 순간이면 못 찾을 수 있다(진행 표시일 뿐)
    expect(done.events.map((e) => e.text)).toEqual(expect.arrayContaining([expect.stringMatching(/^1장\.yarn( · 여는_장면)? 고치는 중$/u)]));
    expect(done.task!.versionId).toContain('AI-맡기기-전');
    expect(done.task!.changedFiles).toEqual(['dialogue/1장.yarn']);
    expect(done.task!.outsideNotes.map((o) => o.text)).toEqual(['- 안드로말리우스: 규칙이라서다.', '+ 안드로말리우스: 규칙이다.']);
    expect(done.task!.replies).toEqual([{ noteId: a, text: '거만한 말투로 바꿈' }]);
    const n = readNotes(root, loadConfig(root)).notes[0]!;
    expect(n).toMatchObject({ status: '반영됨', replies: [{ author: '에이전트', text: '거만한 말투로 바꿈' }] });
  });

  it('API: suggest → stream(SSE) → job', async () => {
    const root = makeProject();
    const a = addNote(root, 4, 'x');
    runnerDeps.resolve = () => ({ file: process.execPath, prefix: [fakeAgent(`process.stdin.resume(); process.stdin.on('end', () => setTimeout(() => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, session_id: 's', structured_output: { suggestions: [] } })), 200));`)] });
    const s = await startServer(4795);
    try {
      const H = { 'X-Story-Studio': '1', 'Content-Type': 'application/json' };
      const base = `http://127.0.0.1:${s.port}`;
      const { job } = await (await fetch(`${base}/api/ai/suggest`, { method: 'POST', headers: H, body: JSON.stringify({ root, agent: 'claude', noteIds: [a] }) })).json();
      expect((await fetch(`${base}/api/ai/task`, { method: 'POST', headers: H, body: JSON.stringify({ root, agent: 'claude', noteIds: [a] }) })).status).toBe(409);
      const res = await fetch(`${base}/api/ai/stream?id=${job}`, { headers: H });
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const text = await res.text();
      expect(text).toContain('data: {"at"');
      expect(text).toMatch(/event: end\ndata: \{.*"state":"done"/u);
      const j = await (await fetch(`${base}/api/ai/job?id=${job}&since=1`, { headers: H })).json();
      expect(j.state).toBe('done');
      expect(j.suggestions[0].comment).toContain('답하지 않았습니다');
      expect((await fetch(`${base}/api/ai/job?id=없음`, { headers: H })).status).toBe(404);
    } finally { s.close(); }
  });

  it('취소는 프로세스를 끄고 cancelled', async () => {
    const root = makeProject();
    const a = addNote(root, 4, 'x');
    const script = fakeAgent(`setTimeout(() => {}, 60000);`);
    runnerDeps.resolve = () => ({ file: process.execPath, prefix: [script] });
    const job = startJob('suggest', { root, agent: 'claude', noteIds: [a] });
    await new Promise((r) => setTimeout(r, 300));
    cancelJob(job.id);
    const done = await waitEnd(job.id);
    expect(done.state).toBe('cancelled');
  }, 20_000);

  it('시간 제한', async () => {
    const root = makeProject();
    const a = addNote(root, 4, 'x');
    runnerDeps.resolve = () => ({ file: process.execPath, prefix: [fakeAgent(`setTimeout(() => {}, 60000);`)] });
    const done = await waitEnd(startJob('suggest', { root, agent: 'claude', noteIds: [a] }, { timeoutMs: 300 }).id);
    expect(done.state).toBe('failed');
    expect(done.error).toContain('시간 제한');
  }, 20_000);
});
