import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, describe, expect, it } from 'vitest';
import { loadProject } from '../src/project.js';
import { buildModel, exportFolder, renderExport, runExport, saveIntoProject } from '../src/export/index.js';
import { buildHtml } from '../src/export/html.js';
import { parseExportArgs } from '../src/export/cli.js';
import { startServer } from '../src/server.js';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const YARN = `// 견본 파일 머리 주석
title: 시작
---
<<declare $돈 = 0>>
<<연출 문_열림>>
가람: 어서 와. {$이름} 씨. #line:a01
// 선택지 앞 주석
-> 산다 <<if $돈 > 10>>
    <<set $돈 -= 10>>
    가람: 고마워. #line:a02
-> 안 산다
    가람: (임시 자리) 거절 대사.
    <<jump 끝>>
<<if $돈 == 0>>
    나루: 빈털터리네. // 말투 확인
<<else>>
    나루: 부자네.
<<endif>>
=> 가람: 또 와.
=> 가람: 잘 가.
<<jump 끝>>
===
title: 끝
---
<<once>>
    나루\\: 특별한 날 \\[처음\\]
<<endonce>>
<<알림 끝남>>
===
`;

function sample(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-export-'));
  dirs.push(root);
  fs.writeFileSync(path.join(root, 'story-studio.json'), JSON.stringify({
    이름: '견본 프로젝트', 대사: ['대사'], 인물: '인물', 명령: ['연출'], 게임변수: ['$이름'], 내보내기: '산출물',
  }));
  fs.mkdirSync(path.join(root, '대사'));
  fs.mkdirSync(path.join(root, '인물'));
  fs.writeFileSync(path.join(root, '대사', 'a.yarn'), YARN);
  fs.writeFileSync(path.join(root, '인물', '가람.md'), '---\n이름: 가람\n별칭: [가게 주인]\n설명: 가게 주인\n---\n');
  return root;
}

describe('대사표 행', () => {
  it('순서·화자·종류·조건·연출·다음을 채운다', () => {
    const model = buildModel(loadProject(sample()));
    const r = model.rows;
    expect(r.map((x) => x.종류)).toEqual(['대사', '선택지', '대사', '선택지', '대사', '대사', '대사', '무작위', '무작위', '대사']);
    expect(r.map((x) => x.번호)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(r.filter((x) => x.노드 === '시작').map((x) => x.순서)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    expect(r[0]).toMatchObject({ ID: 'line:a01', 화자: '가람', 대사: '어서 와. {$이름} 씨.', 연출: '<<연출 문_열림>>', 태그: '#line:a01' });
    expect(r[1]).toMatchObject({ 화자: '(선택)', 대사: '① 산다', 조건: '$돈 > 10' });
    expect(r[2]).toMatchObject({ ID: 'line:a02', 조건: '$돈 > 10 그리고 선택: 산다', 연출: '<<set $돈 -= 10>>' });
    expect(r[3]).toMatchObject({ 대사: '② 안 산다', 조건: '' });
    expect(r[4]).toMatchObject({ ID: '시작_005', 임시: true, 조건: '선택: 안 산다', 다음: '→ 끝' });
    expect(r[4]!.비고).toContain('임시');
    expect(r[5]).toMatchObject({ 화자: '나루', 조건: '$돈 == 0' });
    expect(r[6]).toMatchObject({ 대사: '부자네.', 조건: '그 밖(위 조건이 모두 아닐 때)' });
    expect(r[7]).toMatchObject({ 종류: '무작위', 화자: '가람', 대사: '① 또 와.' });
    expect(r[8]).toMatchObject({ 대사: '② 잘 가.', 조건: '', 다음: '→ 끝' });
    // 막음 표시(\\: \\[)는 읽는 글자로. 콜론을 막았으니 화자가 아니다
    expect(r[9]).toMatchObject({ 노드: '끝', 화자: '', 대사: '나루: 특별한 날 [처음]', 조건: '처음 한 번' });
    expect(r[9]!.비고).toBe('뒤: <<알림 끝남>>');
  });

  it('주석은 고를 때만, 임시 줄은 뺄 수 있다', () => {
    const p = loadProject(sample());
    expect(buildModel(p).rows.some((x) => x.비고.includes('//'))).toBe(false);
    const withC = buildModel(p, { includeComments: true });
    expect(withC.rows[1]!.비고).toBe('// 선택지 앞 주석');
    expect(withC.rows[5]!.비고).toBe('// 말투 확인');
    expect(withC.files[0]!.comments).toEqual(['견본 파일 머리 주석']);
    const noPh = buildModel(p, { includePlaceholders: false });
    expect(noPh.rows.some((x) => x.임시)).toBe(false);
    expect(noPh.rows.length).toBe(9);
  });

  it('파일·노드로 고른다', () => {
    const p = loadProject(sample());
    expect(buildModel(p, { nodes: ['끝'] }).rows.map((x) => x.노드)).toEqual(['끝']);
    expect(buildModel(p, { files: ['없는.yarn'] }).files).toEqual([]);
  });

  it('인물·변수·명령 목록', () => {
    const m = buildModel(loadProject(sample()));
    expect(m.characters.find((c) => c.이름 === '가람')).toMatchObject({ 대사수: 5, 카드: true, 별칭: ['가게 주인'] });
    expect(m.characters.find((c) => c.이름 === '나루')).toMatchObject({ 대사수: 2, 카드: false });
    expect(m.variables.find((v) => v.이름 === '$돈')).toMatchObject({ 선언: '0', 바꾸는곳: 1 });
    expect(m.variables.find((v) => v.이름 === '$이름')).toMatchObject({ 게임변수: true, 읽는곳: 1 });
    expect(m.commands.map((c) => [c.이름, c.등록])).toEqual([['알림', false], ['연출', true]]);
  });
});

describe('파일 만들기', () => {
  it('xlsx: 시트 셋과 머리글, 행 수', async () => {
    const { buffer } = await runExport(loadProject(sample()), 'xlsx');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['대사표', '인물', '변수·명령']);
    const ws = wb.getWorksheet('대사표')!;
    const head = (ws.getRow(1).values as unknown[]).slice(1);
    expect(head).toEqual(['번호', 'ID', '파일', '노드', '순서', '종류', '화자', '대사', '글자 수', '조건', '연출·명령', '다음', '태그', '비고', '원본 줄', '검수 상태', '검수 의견']);
    expect(ws.rowCount).toBe(11);
    expect(ws.getCell('H2').value).toBe('어서 와. {$이름} 씨.');
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect((ws.getCell('A1').font as { name?: string }).name).toBe('맑은 고딕');
    expect((wb.getWorksheet('인물')!.getRow(1).values as unknown[]).slice(1)).toEqual(['이름', '별칭', '설명', '대사 수', '카드']);
    expect(wb.getWorksheet('변수·명령')!.rowCount).toBeGreaterThan(3);
  });

  it('docx: 비어 있지 않은 Word 파일이고 맑은 고딕을 쓴다', async () => {
    const { buffer } = await runExport(loadProject(sample()), 'docx');
    expect(buffer.length).toBeGreaterThan(3000);
    expect(buffer.subarray(0, 2).toString()).toBe('PK');
    const s = buffer.toString('latin1');
    expect(s).toContain('word/document.xml');
  });

  it('html: 모든 대사·선택지가 들어 있다', () => {
    const m = buildModel(loadProject(sample()), { includeComments: true });
    const html = buildHtml(m);
    for (const r of m.rows) {
      const text = r.대사.replace(/^[①-⑳] /u, '');
      const escd = text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
      expect(html.replace(/<span class="var">(.*?)<\/span>/gu, '$1')).toContain(escd);
    }
    expect(html).toContain('@page');
    expect(html).toContain('counter(pages)');
    expect(html).toContain('▶ 선택');
    expect(html).toContain('[연출 문_열림]');
    expect(html).toContain('class="row line ph"');
    expect(html).toContain('// 말투 확인');
    expect(html).toContain('window.print()');
  });

  it('쪽 나누기·표지 옵션', () => {
    const m = buildModel(loadProject(sample()));
    expect(buildHtml(m, { pageBreak: 'node' })).toContain('class="node pb"');
    expect(buildHtml(m, { titlePage: false })).not.toContain('class="cover"');
  });
});

describe('저장', () => {
  it('프로젝트 안 내보내기 폴더에 덮어쓰지 않고 번호를 붙인다', async () => {
    const root = sample();
    expect(exportFolder(root)).toBe('산출물');
    const model = buildModel(loadProject(root), { date: '2026-01-02T00:00:00' });
    const buf = await renderExport(model, 'html');
    const a = saveIntoProject(root, '산출물', '대본.html', buf);
    const b = saveIntoProject(root, '산출물', '대본.html', Buffer.from('x'));
    expect(path.basename(a)).toBe('대본.html');
    expect(path.basename(b)).toBe('대본_2.html');
    expect(fs.readFileSync(a).equals(buf)).toBe(true);
    expect(() => saveIntoProject(root, '../밖', 'x.html', buf)).toThrow();
  });

  it('명령줄 옵션', () => {
    expect(parseExportArgs(['--형식', 'xlsx,pdf', '--파일', 'a.yarn', '--주석', '--쪽나눔=node'])).toEqual({
      formats: ['xlsx', 'pdf'], out: undefined,
      opts: { files: ['a.yarn'], includeComments: true, pageBreak: 'node' },
    });
    expect(() => parseExportArgs(['--형식', 'pptx'])).toThrow();
  });

  it('서버: 파일을 내려주고, save 면 프로젝트에도 남긴다', async () => {
    const root = sample();
    const s = await startServer(4720);
    try {
      const H = { 'X-Story-Studio': '1', 'Content-Type': 'application/json' };
      const base = `http://127.0.0.1:${s.port}`;
      const info = await (await fetch(`${base}/api/export/info?root=${encodeURIComponent(root)}`, { headers: H })).json();
      expect(info.folder).toBe('산출물');
      const r = await fetch(`${base}/api/export`, { method: 'POST', headers: H, body: JSON.stringify({ root, format: 'xlsx', options: { nodes: ['끝'] }, save: true }) });
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toContain('spreadsheetml');
      const saved = decodeURIComponent(r.headers.get('x-saved-path') ?? '');
      expect(saved.startsWith('산출물/')).toBe(true);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await r.arrayBuffer());
      expect(wb.getWorksheet('대사표')!.rowCount).toBe(2);
      expect(fs.existsSync(path.join(root, saved))).toBe(true);
      // 저장하지 않은 편집 반영
      const r2 = await fetch(`${base}/api/export`, { method: 'POST', headers: H, body: JSON.stringify({ root, format: 'html', overrides: { '대사/a.yarn': 'title: 새\n---\n가람: 고친 줄\n===\n' } }) });
      expect(await r2.text()).toContain('고친 줄');
      const bad = await fetch(`${base}/api/export`, { method: 'POST', headers: H, body: JSON.stringify({ root, format: 'xlsx', save: true, folder: '../밖' }) });
      expect(bad.status).toBe(403);
    } finally { s.close(); }
  });
});
