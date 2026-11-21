import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/server.js';

let base = '';
let close = () => {};
const dirs: string[] = [];

beforeAll(async () => {
  const s = await startServer(4700);
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
});
afterAll(() => { close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-srv-'));
  dirs.push(d);
  return d;
}

const H = { 'X-Story-Studio': '1', 'Content-Type': 'application/json' };
const get = (p: string, o: Record<string, string>) => fetch(`${base}${p}?${new URLSearchParams(o)}`, { headers: H });
const put = (body: object) => fetch(`${base}/api/file`, { method: 'PUT', headers: H, body: JSON.stringify(body) });

describe('서버', () => {
  it('머리글 없는 요청과 프로젝트 밖 경로를 막는다', async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'story-studio.json'), '{}');
    expect((await fetch(`${base}/api/recent`)).status).toBe(403);
    expect((await get('/api/file', { root, path: '../x.yarn' })).status).toBe(403);
    expect((await get('/api/file', { root, path: '.GIT/config' })).status).toBe(403);
  });

  it('프로젝트 안 링크(정션)를 따라 밖으로 쓰지 못한다', async () => {
    const root = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(root, 'story-studio.json'), '{}');
    fs.symlinkSync(outside, path.join(root, 'link'), 'junction');
    const r = await put({ root, path: 'link/evil.yarn', content: 'x' });
    expect(r.status).toBe(403);
    expect(fs.existsSync(path.join(outside, 'evil.yarn'))).toBe(false);
  });

  it('UTF-8 이 아닌 파일은 열지도 덮어쓰지도 않는다', async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'story-studio.json'), '{}');
    const cp949 = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]); // "한글" CP949
    fs.writeFileSync(path.join(root, 'a.md'), cp949);
    expect((await get('/api/file', { root, path: 'a.md' })).status).toBe(415);
    expect((await put({ root, path: 'a.md', content: 'x', hash: 'h' })).status).toBe(415);
    expect(fs.readFileSync(path.join(root, 'a.md')).equals(cp949)).toBe(true);
  });

  it('불러온 뒤 바깥에서 바뀐 파일은 409, force 면 덮어쓴다', async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'story-studio.json'), '{}');
    fs.writeFileSync(path.join(root, 'a.yarn'), 'title: a\r\n---\r\n===\r\n');
    const f = await (await get('/api/file', { root, path: 'a.yarn' })).json() as { hash: string; content: string };
    expect(f.content.includes('\r\n')).toBe(true);
    fs.writeFileSync(path.join(root, 'a.yarn'), 'title: b\n---\n===\n');
    expect((await put({ root, path: 'a.yarn', content: 'mine', hash: f.hash })).status).toBe(409);
    expect((await put({ root, path: 'a.yarn', content: 'mine', hash: f.hash, force: true })).status).toBe(200);
    expect(fs.readFileSync(path.join(root, 'a.yarn'), 'utf8')).toBe('mine');
  });
});
