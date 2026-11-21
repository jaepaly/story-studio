// 내보내기 입구. 서버·명령줄이 이것만 부른다.

import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_NAME, type Project } from '../project.js';
import { buildModel, type ExportModel } from './model.js';
import { buildXlsx } from './xlsx.js';
import { buildHtml } from './html.js';
import { buildDocx } from './docx.js';
import { findBrowser, htmlToPdf } from './pdf.js';
import type { ExportFormat, ExportOptions } from './types.js';

export { buildModel } from './model.js';
export { findBrowser } from './pdf.js';
export * from './types.js';

export const DEFAULT_FOLDER = '내보내기';

export const MIME: Record<ExportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  html: 'text/html; charset=utf-8',
  pdf: 'application/pdf',
};

export class ExportError extends Error {}

/** story-studio.json 의 "내보내기" (없으면 내보내기/) */
export function exportFolder(root: string): string {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, CONFIG_NAME), 'utf8')) as { 내보내기?: unknown };
    if (typeof raw.내보내기 === 'string' && raw.내보내기.trim()) return raw.내보내기.trim();
  } catch { /* 설정을 못 읽으면 기본값 */ }
  return DEFAULT_FOLDER;
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

export function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_').replace(/\s+/gu, ' ').trim().replace(/[. ]+$/u, '') || '프로젝트';
}

/** 예: Game2_대사표_20261121.xlsx, Game2_대본_20261121.docx */
export function exportFileName(model: ExportModel, format: ExportFormat): string {
  const kind = format === 'xlsx' ? '대사표' : '대본';
  return `${safeName(model.projectName)}_${kind}_${stamp(model.date)}.${format}`;
}

export async function renderExport(model: ExportModel, format: ExportFormat, opts: ExportOptions = {}): Promise<Buffer> {
  switch (format) {
    case 'xlsx': return buildXlsx(model);
    case 'docx': return buildDocx(model, opts);
    case 'html': return Buffer.from(buildHtml(model, opts), 'utf8');
    case 'pdf': {
      const browser = findBrowser();
      if (!browser) throw new ExportError('PDF 를 만들 Chrome·Edge 를 찾지 못했습니다. html 로 내보내 브라우저에서 인쇄(PDF로 저장)하세요.');
      const pdf = await htmlToPdf(buildHtml(model, opts), browser);
      if (!pdf) throw new ExportError('PDF 를 만들지 못했습니다.');
      return pdf;
    }
    default: throw new ExportError(`모르는 형식입니다: ${String(format)}`);
  }
}

export async function runExport(project: Project, format: ExportFormat, opts: ExportOptions = {}, sources?: Record<string, string>) {
  const model = buildModel(project, opts, sources);
  if (!model.files.length) throw new ExportError('고른 범위에 노드가 없습니다.');
  const buffer = await renderExport(model, format, opts);
  return { buffer, filename: exportFileName(model, format), mime: MIME[format], model };
}

function isUnder(base: string, target: string) {
  const r = path.relative(base, target);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

/** 같은 이름이 있으면 _2, _3 … 을 붙인다. 이미 있는 파일은 절대 덮어쓰지 않는다. */
export function uniquePath(dir: string, filename: string): string {
  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  let p = path.join(dir, filename);
  for (let n = 2; fs.existsSync(p); n++) p = path.join(dir, `${stem}_${n}${ext}`);
  return p;
}

/** 프로젝트 안 내보내기 폴더에 저장하고 절대 경로를 돌려준다. folder 는 프로젝트 기준 상대 경로만. */
export function saveIntoProject(root: string, folder: string, filename: string, buffer: Buffer): string {
  const dir = path.resolve(root, folder || DEFAULT_FOLDER);
  if (!isUnder(root, dir)) throw new ExportError('내보내기 폴더는 프로젝트 폴더 안이어야 합니다.');
  if (path.relative(root, dir).split(path.sep).some((p) => /^(\.git|node_modules)$/iu.test(p))) throw new ExportError('그 폴더에는 저장할 수 없습니다.');
  fs.mkdirSync(dir, { recursive: true });
  // 링크(정션)를 따라 밖으로 나가지 않는지
  if (!isUnder(fs.realpathSync(root), fs.realpathSync(dir))) throw new ExportError('링크를 따라가면 프로젝트 폴더 밖입니다.');
  const out = uniquePath(dir, safeName(filename));
  fs.writeFileSync(out, buffer, { flag: 'wx' }); // wx: 있으면 실패(덮어쓰기 금지)
  return out;
}

/** 프로젝트 밖 아무 폴더에 저장(명령줄 --출력). 역시 덮어쓰지 않는다. */
export function saveTo(dir: string, filename: string, buffer: Buffer): string {
  fs.mkdirSync(dir, { recursive: true });
  const out = uniquePath(dir, safeName(filename));
  fs.writeFileSync(out, buffer, { flag: 'wx' });
  return out;
}
