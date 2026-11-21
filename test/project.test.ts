import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadProject } from '../src/project.js';
import { runChecks } from '../src/checks.js';
import { diffVersions, getBaseline, listVersions, saveVersion, setBaseline } from '../src/versions.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function makeProject(files: Record<string, string>, config: object) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-'));
  dirs.push(root);
  fs.writeFileSync(path.join(root, 'story-studio.json'), JSON.stringify({ 이름: '시험', 대사: ['대사'], 인물: '인물', ...config }));
  for (const [p, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), src);
  }
  return root;
}

const DOGAEBI = `---\n이름: 도깨비\n별칭: [김서방]\n금지: [습니다]\n금지정규식: ["요[.!?]?$"]\n---\n하오체를 쓴다.\n`;

describe('점검', () => {
  it('없는 노드, 갈 수 없는 노드, 모르는 화자·명령·변수, 말투', () => {
    const root = makeProject({
      '대사/a.yarn': [
        'title: 시작', '---',
        '도깨비: 갚았습니다.',
        '김서방: 갚았어요',
        '도깨비: 적었소?',
        '강만수: 응.',
        '<<춤추기>>',
        '<<if $외상 > 0>>', '도깨비: 아직이오.', '<<endif>>',
        '<<jump 없는곳>>', '===',
        'title: 외딴곳', '---', '===',
      ].join('\n'),
      '인물/도깨비.md': DOGAEBI,
      '인물/설명.md': '# 인물 폴더 설명 (머리글 없음 → 카드 아님)\n',
    }, { 시작노드: ['시작'], 명령: ['전투_시작'] });
    const ds = runChecks(loadProject(root));
    const codes = ds.map((d) => `${d.code}:${d.line}`);
    expect(codes).toContain('voice:3');       // 습니다
    expect(codes).toContain('voice:4');       // 별칭 김서방으로 말해도 도깨비 규칙, 요$
    expect(codes).not.toContain('voice:5');   // 하오체는 통과
    expect(codes).toContain('speaker:6');     // 카드 없는 강만수
    expect(codes).toContain('command:7');
    expect(codes).toContain('variable:8');    // $외상 선언 없음
    expect(codes).toContain('jump:11');
    expect(codes).toContain('reach:13');      // 외딴곳
    expect(ds.filter((d) => d.severity === 'error').map((d) => d.code)).toEqual(['jump']);
  });

  it('게임변수와 선언, 같은 제목 노드', () => {
    const root = makeProject({
      '대사/a.yarn': 'title: a\n---\n<<declare $쓴글 = "">>\n「{$쓴글}」{$판_결과}\n===\n',
      '대사/b.yarn': 'title: a\n---\n===\n',
    }, { 게임변수: ['$판_결과'] });
    const ds = runChecks(loadProject(root));
    expect(ds.filter((d) => d.code === 'variable')).toEqual([]);
    expect(ds.find((d) => d.code === 'duplicate')?.file).toBe('대사/b.yarn');
  });
});

describe('판과 비교', () => {
  it('판을 저장하고 노드 단위로 비교한다', () => {
    const root = makeProject({
      '대사/a.yarn': 'title: 시작\n---\n가\n나\n===\ntitle: 지울것\n---\n없어질 줄\n===\n',
      '인물/도깨비.md': DOGAEBI,
    }, {});
    const p = loadProject(root);
    const v1 = saveVersion(p, '첫 판');
    expect(v1.files).toEqual(['대사/a.yarn', '인물/도깨비.md']);
    setBaseline(p, v1.id);
    fs.writeFileSync(path.join(root, '대사/a.yarn'), 'title: 시작\n---\n가\n다\n===\ntitle: 새것\n---\n새 줄\n===\n');
    fs.writeFileSync(path.join(root, '인물/도깨비.md'), DOGAEBI.replace('하오체', '하오체만'));
    const d = diffVersions(loadProject(root), getBaseline(p)!);
    const byTitle = Object.fromEntries(d.nodes.map((n) => [n.title, n]));
    expect(byTitle['시작']!.status).toBe('changed');
    expect(byTitle['시작']!.ops.filter((o) => o.op !== 'same').map((o) => o.op + o.text)).toEqual(['del나', 'add다']);
    expect(byTitle['새것']!.status).toBe('added');
    expect(byTitle['지울것']!.status).toBe('removed');
    expect(d.otherFiles.map((f) => f.file)).toEqual(['인물/도깨비.md']);
    expect(listVersions(p).length).toBe(1);
  });

  it('머리글만 바뀐 노드, 같은 제목 노드 묶음도 비교에 나온다', () => {
    const src = (tag: string, line: string) => `title: 장면\nwhen: always\ntags: ${tag}\n---\n가\n===\ntitle: 장면\nwhen: always\n---\n${line}\n===\n`;
    const root = makeProject({ '대사/a.yarn': src('낮', '첫') }, {});
    const v = saveVersion(loadProject(root), '');
    fs.writeFileSync(path.join(root, '대사/a.yarn'), src('밤', '둘'));
    const d = diffVersions(loadProject(root), v.id);
    expect(d.nodes.map((n) => n.title).sort()).toEqual(['장면', '장면 (2)']);
    const first = d.nodes.find((n) => n.title === '장면')!;
    expect(first.ops.filter((o) => o.op === 'add')).toEqual([{ op: 'add', text: 'tags: 밤', newLine: 3 }]);
  });
});
