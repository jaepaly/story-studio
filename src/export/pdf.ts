// PDF: 설치된 Chrome·Edge 를 headless 로 띄워 대본 html 을 인쇄한다. 브라우저가 없으면 만들지 않는다.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function findBrowser(): string | null {
  const env = process.env.STORY_STUDIO_CHROME;
  if (env && fs.existsSync(env)) return env;
  const cands: string[] = [];
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA,
      'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean) as string[];
    for (const r of roots) {
      cands.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      cands.push(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    cands.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  return cands.find((c) => fs.existsSync(c)) ?? null;
}

/** html 글을 PDF 로. 브라우저가 없으면 null */
export async function htmlToPdf(html: string, browser = findBrowser()): Promise<Buffer | null> {
  if (!browser) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-studio-pdf-'));
  try {
    const src = path.join(dir, 'script.html');
    const out = path.join(dir, 'script.pdf');
    fs.writeFileSync(src, html, 'utf8');
    await new Promise<void>((resolve, reject) => {
      // 사용 중인 브라우저 프로필과 겹치지 않게 빈 프로필 폴더를 따로 쓴다
      const p = spawn(browser, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        `--user-data-dir=${path.join(dir, 'profile')}`, '--no-pdf-header-footer', '--run-all-compositor-stages-before-draw',
        `--print-to-pdf=${out}`, pathToFileURL(src).href,
      ], { stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(() => { p.kill(); reject(new Error('PDF 만들기가 60초 안에 끝나지 않았습니다.')); }, 60_000);
      p.on('error', (e) => { clearTimeout(timer); reject(e); });
      p.on('exit', () => { clearTimeout(timer); resolve(); });
    });
    if (!fs.existsSync(out)) throw new Error('브라우저가 PDF 를 만들지 못했습니다.');
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** PDF 쪽 수(대략). /Type /Page 개수를 센다 */
export function pdfPageCount(buf: Buffer): number {
  return (buf.toString('latin1').match(/\/Type\s*\/Page(?!s)/gu) ?? []).length;
}
