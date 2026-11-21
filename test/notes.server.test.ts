import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/server.js';

let base = '';
let close = () => {};
const dirs: string[] = [];
beforeAll(async () => { const s = await startServer(4760); base = `http://127.0.0.1:${s.port}`; close = s.close; });
afterAll(() => { close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const H = { 'X-Story-Studio': '1', 'Content-Type': 'application/json' };
const post = (body: object, headers: Record<string, string> = H) => fetch(`${base}/api/notes`, { method: 'POST', headers, body: JSON.stringify(body) });

describe('메모 API', () => {
  it('머리글 없으면 막고, 추가·목록·충돌·프로젝트 밖 경로', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-nsrv-'));
    dirs.push(root);
    fs.writeFileSync(path.join(root, 'story-studio.json'), '{}');
    fs.writeFileSync(path.join(root, 'a.yarn'), 'title: a\n---\n파이몬: 어서 와.\n===\n');

    expect((await post({ root, op: 'add', file: 'a.yarn', line: 3, text: 'x' }, { 'Content-Type': 'application/json' })).status).toBe(403);
    expect((await post({ root, op: 'add', file: '../a.yarn', line: 1, text: 'x' })).status).toBe(403);

    const added = await (await post({ root, op: 'add', file: 'a.yarn', line: 3, text: '거칠게', author: '사용자' })).json();
    expect(added.notes[0]).toMatchObject({ node: 'a', anchor: '파이몬: 어서 와.', resolved: { state: 'ok', line: 3 } });

    // 바깥(에이전트)에서 같은 메모에 답을 달면, 불러올 때 받은 rev 로는 지울 수 없다
    const file = path.join(root, '메모.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '\n- 답 [에이전트 2026-11-21 10:00] 고침\n');
    const r = await post({ root, op: 'delete', id: added.id, rev: added.notes[0].rev });
    expect(r.status).toBe(409);
    const j = await r.json();
    expect(j.detail.notes[0].replies[0].text).toBe('고침');

    const list = await (await fetch(`${base}/api/notes?${new URLSearchParams({ root })}`, { headers: H })).json();
    expect(list.notes).toHaveLength(1);
  });
});
