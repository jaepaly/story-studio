// 서버 API: 내보내기. server.ts 의 경로 검사 함수를 받아 쓴다.
//   GET  /api/export/info   PDF 를 만들 브라우저가 있는지, 내보내기 폴더
//   POST /api/export        { root, format, options, overrides?, save?, folder? } → 파일 내용(내려받기)
//                           save 면 프로젝트 안 내보내기 폴더에도 저장(덮어쓰지 않음). 저장 위치는 X-Saved-Path 머리글

import type http from 'node:http';
import path from 'node:path';
import { loadProject } from '../project.js';
import { assignProjectLineIds } from './lineIds.js';
import { EXPORT_FORMATS, ExportError, exportFolder, findBrowser, runExport, saveIntoProject, type ExportFormat, type ExportInfo, type ExportOptions } from './index.js';

interface Deps {
  projectRoot: (raw: unknown) => string;
  inside: (root: string, rel: unknown) => string;
  HttpError: new (status: number, message: string) => Error;
}

type Handler = (q: URLSearchParams, body: any, res: http.ServerResponse) => unknown;

function cleanOptions(o: any): ExportOptions {
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
  return {
    files: strs(o?.files),
    nodes: strs(o?.nodes),
    includeComments: !!o?.includeComments,
    includePlaceholders: o?.includePlaceholders !== false,
    titlePage: o?.titlePage !== false,
    pageBreak: ['node', 'file', 'none'].includes(o?.pageBreak) ? o.pageBreak : 'file',
    showTags: !!o?.showTags,
    lineIds: !!o?.lineIds,
  };
}

export function exportRoutes({ projectRoot, inside, HttpError }: Deps): Record<string, Handler> {
  return {
    'GET /api/export/info': (q): ExportInfo => {
      const root = projectRoot(q.get('root'));
      return { browser: findBrowser(), folder: exportFolder(root) };
    },

    'POST /api/export': async (_q, b, res) => {
      const root = projectRoot(b.root);
      const format = b.format as ExportFormat;
      if (!EXPORT_FORMATS.includes(format)) throw new HttpError(400, `모르는 형식입니다: ${String(b.format)}`);
      const overrides: Record<string, string> = {};
      for (const [k, v] of Object.entries(b.overrides ?? {})) { inside(root, k); overrides[k] = String(v); }
      const opts = cleanOptions(b.options);
      let idsAdded = 0;
      if (opts.lineIds && format === 'xlsx') {
        if (Object.keys(overrides).some((k) => k.endsWith('.yarn'))) {
          throw new HttpError(409, '저장하지 않은 대사 파일이 있어 줄 ID 를 붙이지 않았습니다. 먼저 저장(Ctrl+S)하고 다시 내보내세요.');
        }
        idsAdded = assignProjectLineIds(loadProject(root).files.map((f) => f.path), opts.files, (rel) => inside(root, rel));
      }
      let out;
      try {
        out = await runExport(loadProject(root, overrides), format, opts, overrides);
      } catch (e) {
        if (e instanceof ExportError) throw new HttpError(format === 'pdf' ? 501 : 400, e.message);
        throw e;
      }
      let saved: string | undefined;
      if (b.save) {
        const folder = typeof b.folder === 'string' && b.folder.trim() ? b.folder.trim() : exportFolder(root);
        inside(root, folder); // 프로젝트 밖·.git 막기
        try { saved = saveIntoProject(root, folder, out.filename, out.buffer); } catch (e) {
          throw new HttpError(e instanceof ExportError ? 403 : 500, (e as Error).message);
        }
      }
      res.writeHead(200, {
        'Content-Type': out.mime,
        'Content-Length': out.buffer.length,
        'Content-Disposition': `attachment; filename="export.${format}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
        'X-File-Name': encodeURIComponent(out.filename),
        ...(saved ? { 'X-Saved-Path': encodeURIComponent(path.relative(root, saved).split(path.sep).join('/')) } : {}),
        'X-Line-Ids-Added': String(idsAdded),
        'Cache-Control': 'no-store',
      });
      res.end(out.buffer);
      return undefined;
    },
  };
}
