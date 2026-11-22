// 명령줄: story-studio 내보내기 [프로젝트 폴더] --형식 xlsx,docx,html,pdf [--파일 a.yarn,b.yarn] …

import path from 'node:path';
import { loadProject, type Project } from '../project.js';
import { assignProjectLineIds } from './lineIds.js';
import { ExportError, exportFolder, findBrowser, renderExport, saveIntoProject, saveTo, buildModel, exportFileName, EXPORT_FORMATS, type ExportFormat, type ExportOptions } from './index.js';

export const EXPORT_USAGE = `  내보내기 [옵션]    대사표(xlsx)·대본(html·docx·pdf) 만들기 (export)
      --형식 xlsx,docx,html,pdf   (기본 xlsx,docx,html)
      --파일 a.yarn,b.yarn        이 파일만        --노드 노드1,노드2   이 노드만
      --출력 폴더                 (기본: 프로젝트의 "내보내기" 폴더. 같은 이름이 있으면 _2 를 붙임)
      --주석  // 주석 넣기        --임시빼기  "(임시 …)" 줄 빼기
      --쪽나눔 file|node|none     --표지없음  --태그  (#line: 등 태그 보이기)
      --줄ID  대사표: ID 없는 줄에 #line: 을 붙여 원고에 저장(한 번 붙은 ID 는 그대로)`;

const FLAG_ALIAS: Record<string, string> = {
  '--format': '--형식', '--file': '--파일', '--files': '--파일', '--node': '--노드', '--nodes': '--노드', '--out': '--출력',
  '--comments': '--주석', '--no-placeholders': '--임시빼기', '--page-break': '--쪽나눔', '--no-title': '--표지없음', '--tags': '--태그', '--line-ids': '--줄ID',
};

export function parseExportArgs(args: string[]): { formats: ExportFormat[]; opts: ExportOptions; out?: string } {
  const opts: ExportOptions = {};
  let formats: ExportFormat[] = ['xlsx', 'docx', 'html'];
  let out: string | undefined;
  const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]!;
    const [k0, inline] = raw.includes('=') ? [raw.slice(0, raw.indexOf('=')), raw.slice(raw.indexOf('=') + 1)] : [raw, undefined];
    const k = FLAG_ALIAS[k0] ?? k0;
    const val = () => inline ?? args[++i];
    switch (k) {
      case '--형식': {
        const fs = list(val()).map((f) => f.toLowerCase().replace(/^\./u, ''));
        const bad = fs.filter((f) => !EXPORT_FORMATS.includes(f as ExportFormat));
        if (bad.length) throw new ExportError(`모르는 형식: ${bad.join(', ')} (xlsx, docx, html, pdf 중에서)`);
        formats = fs as ExportFormat[];
        break;
      }
      case '--파일': opts.files = list(val()).map((f) => f.split(path.sep).join('/')); break;
      case '--노드': opts.nodes = list(val()); break;
      case '--출력': out = val(); break;
      case '--주석': opts.includeComments = true; break;
      case '--임시빼기': opts.includePlaceholders = false; break;
      case '--쪽나눔': {
        const v = val();
        if (v !== 'file' && v !== 'node' && v !== 'none') throw new ExportError('--쪽나눔 은 file, node, none 중 하나입니다.');
        opts.pageBreak = v; break;
      }
      case '--표지없음': opts.titlePage = false; break;
      case '--태그': opts.showTags = true; break;
      case '--줄ID': opts.lineIds = true; break;
      default: throw new ExportError(`모르는 옵션: ${raw}`);
    }
  }
  return { formats, opts, out };
}

export async function exportCommand(projectIn: Project, args: string[]): Promise<number> {
  let project = projectIn;
  let parsed;
  try { parsed = parseExportArgs(args); } catch (e) { console.error((e as Error).message); return 1; }
  const { formats, opts, out } = parsed;
  if (opts.lineIds && formats.includes('xlsx')) {
    const root = project.root;
    const n = assignProjectLineIds(project.files.map((f) => f.path), opts.files, (rel) => path.resolve(root, rel));
    if (n) { console.log(`줄 ID ${n}개를 원고에 붙여 저장했습니다.`); project = loadProject(root); }
  }
  const model = buildModel(project, opts);
  if (!model.files.length) { console.error('고른 범위에 노드가 없습니다. --파일·--노드 를 확인하세요.'); return 1; }
  console.log(`${project.config.이름}: 파일 ${model.files.length}, 노드 ${model.files.reduce((s, f) => s + f.nodes.length, 0)}, 대사·선택지 ${model.rows.length}`);
  let failed = 0;
  for (const f of formats) {
    if (f === 'pdf' && !findBrowser()) {
      console.log('pdf: Chrome·Edge 를 찾지 못해 건너뜁니다. html 을 브라우저에서 열어 인쇄(PDF로 저장)하세요.');
      continue;
    }
    try {
      const buf = await renderExport(model, f, opts);
      const name = exportFileName(model, f);
      const saved = out ? saveTo(path.resolve(out), name, buf) : saveIntoProject(project.root, exportFolder(project.root), name, buf);
      console.log(`${f}: ${saved}`);
    } catch (e) {
      failed++;
      console.error(`${f}: ${(e as Error).message}`);
    }
  }
  return failed ? 2 : 0;
}
