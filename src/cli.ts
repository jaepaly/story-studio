// 명령줄: story-studio <명령> [프로젝트 폴더] [인자]
//   점검 | check          대사·인물 카드 점검
//   판저장 | save [이름]   지금 원고를 새 판으로 저장
//   판목록 | versions      저장한 판 목록
//   기준판 | baseline <판> 기준판 정하기 (판 이름 생략 시 지금 기준판 보기)
//   비교 | diff [판] [판]  기준판(또는 첫 판) 대비 바뀐 곳
//   메모 | notes ...       줄 메모(수정 요청) 보기·답·반영 (src/notesCli.ts)
//   내보내기 | export      대사표·대본 파일 만들기 (src/export/cli.ts)

import fs from 'node:fs';
import path from 'node:path';
import { findProjectRoot, loadConfig, loadProject } from './project.js';
import { runChecks } from './checks.js';
import { diffVersions, getBaseline, listVersions, saveVersion, setBaseline } from './versions.js';
import type { Diagnostic } from './yarn/ast.js';
import { exportCommand, EXPORT_USAGE } from './export/cli.js';

const ALIAS: Record<string, string> = {
  open: '열기', check: '점검', save: '판저장', versions: '판목록', baseline: '기준판', diff: '비교', notes: '메모',
  export: '내보내기',
};

async function main(argv: string[]): Promise<number> {
  const [rawCmd, ...rest] = argv;
  const cmd = ALIAS[rawCmd ?? ''] ?? rawCmd;
  if (!cmd || cmd === 'help' || cmd === '도움말') { usage(); return cmd ? 0 : 1; }

  if (cmd === '열기') {
    const { startServer } = await import('./server.js');
    const target = rest[0] && isDir(rest[0]) ? findProjectRoot(path.resolve(rest[0])) : findProjectRoot(process.cwd());
    const { port } = await startServer(Number(process.env.STORY_STUDIO_PORT) || 4321);
    const url = `http://127.0.0.1:${port}/${target ? `?root=${encodeURIComponent(target)}` : ''}`;
    console.log(`story-studio: ${url}
끄려면 이 창에서 Ctrl+C`);
    if (!process.env.STORY_STUDIO_NO_OPEN) {
      const { spawn } = await import('node:child_process');
      if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
      else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    return new Promise<number>(() => {});
  }

  // 첫 인자가 폴더면 프로젝트 위치로 쓴다
  let start = process.cwd();
  if (rest[0] && isDir(rest[0])) start = path.resolve(rest.shift()!);
  const root = findProjectRoot(start);
  if (!root) { console.error('story-studio.json 이 있는 프로젝트 폴더를 찾지 못했습니다.'); return 1; }
  if (cmd === '메모') {
    const { runNotesCommand } = await import('./notesCli.js');
    return runNotesCommand(root, loadConfig(root), rest);
  }
  const project = loadProject(root);

  switch (cmd) {
    case '점검': {
      const ds = runChecks(project);
      printDiagnostics(ds);
      const n = { error: 0, warning: 0, info: 0 };
      for (const d of ds) n[d.severity]++;
      const nodes = project.files.reduce((s, f) => s + f.nodes.length, 0);
      console.log(`\n${project.config.이름}: 파일 ${project.files.length}, 노드 ${nodes}, 인물 ${project.characters.length} — 오류 ${n.error}, 경고 ${n.warning}, 참고 ${n.info}`);
      return n.error ? 2 : 0;
    }
    case '판저장': {
      const v = saveVersion(project, rest.join(' '));
      console.log(`판 저장: ${v.id} (파일 ${v.files.length})`);
      if (!getBaseline(project)) { setBaseline(project, v.id); console.log('기준판이 없어서 이 판을 기준판으로 정했습니다.'); }
      return 0;
    }
    case '판목록': {
      const base = getBaseline(project);
      const vs = listVersions(project);
      if (!vs.length) console.log('저장한 판이 없습니다.');
      for (const v of vs) console.log(`${v.id === base ? '* ' : '  '}${v.id}  (파일 ${v.files.length})`);
      return 0;
    }
    case '기준판': {
      if (!rest[0]) { console.log(getBaseline(project) ?? '기준판이 없습니다.'); return 0; }
      setBaseline(project, rest[0]);
      console.log(`기준판: ${rest[0]}`);
      return 0;
    }
    case '비교': {
      const from = rest[0] ?? getBaseline(project) ?? listVersions(project)[0]?.id;
      if (!from) { console.error('비교할 판이 없습니다. 먼저 판저장을 하세요.'); return 1; }
      const d = diffVersions(project, from, rest[1]);
      console.log(`${d.from} → ${d.to}: +${d.added} -${d.removed}`);
      for (const n of [...d.nodes, ...d.otherFiles]) {
        const name = 'title' in n ? `노드 ${n.title} (${n.file})` : `파일 ${n.file}`;
        console.log(`\n== ${name} [${STATUS[n.status]}]`);
        for (const o of n.ops) if (o.op !== 'same') console.log(`${o.op === 'add' ? '+' : '-'} ${o.text}`);
      }
      return 0;
    }
    case '내보내기':
      return exportCommand(project, rest);
    default:
      console.error(`모르는 명령: ${rawCmd}`); usage(); return 1;
  }
}

function isDir(p: string) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

const STATUS = { added: '새로 생김', removed: '없어짐', changed: '바뀜', moved: '파일 옮김' } as const;
const MARK = { error: '오류', warning: '경고', info: '참고' } as const;

function printDiagnostics(ds: Diagnostic[]) {
  for (const d of ds) console.log(`${d.file}:${d.line}  [${MARK[d.severity]}] ${d.message}${d.node ? `  (노드 ${d.node})` : ''}`);
}

function usage() {
  console.log(`story-studio <명령> [프로젝트 폴더]
  열기              화면 열기 (브라우저)
  점검              대사·인물 카드 점검
  판저장 [이름]     지금 원고를 새 판으로 저장
  판목록            저장한 판 목록 (* 가 기준판)
  기준판 [판]       기준판 정하기 / 보기
  비교 [판] [판]    기준판 대비 바뀐 곳 (두 번째 판을 생략하면 지금 원고)
  메모 [--모두]     열린 줄 메모(수정 요청) 보기
  메모 답 <id> "글"   메모에 답 달기 · 메모 반영 <id> ["글"]  반영됨으로 바꾸기
${EXPORT_USAGE}`);
}

main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
