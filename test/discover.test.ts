import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findProjects } from '../src/discover.js';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-disc-'));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

function project(rel: string, name?: string) {
  const dir = path.join(base, rel);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'story-studio.json'), JSON.stringify(name ? { 이름: name } : {}));
  return dir;
}

describe('프로젝트 찾기', () => {
  it('깊이 안의 프로젝트를 이름과 함께 찾고, node_modules·.git·너무 깊은 곳은 건너뛴다', async () => {
    const a = project('게임/Game2', '마왕 대전');
    const b = project('작업/소설/외전');
    project('게임/node_modules/pkg', '건너뜀');
    project('게임/.git/x', '건너뜀');
    project('a/b/c/d/e/f', '너무 깊음');
    const found = await findProjects({ starts: [{ dir: base, depth: 4 }] });
    expect(found.map((f) => f.root).sort()).toEqual([a, b].sort());
    expect(found.find((f) => f.root === a)?.이름).toBe('마왕 대전');
    expect(found.find((f) => f.root === b)?.이름).toBe('외전'); // 이름이 없으면 폴더 이름
  });
});
