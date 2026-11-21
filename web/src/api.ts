// 서버 호출. 모든 API 요청에 전용 머리글을 붙인다(서버가 이것 없는 요청을 거절).
import type { ProjectSummary } from '../../src/summary';
import type { DiffResult, VersionInfo } from '../../src/versions';
import type { YarnFile } from '../../src/yarn/ast';

export type { ProjectSummary, DiffResult, VersionInfo, YarnFile };
export type ProjectData = ProjectSummary & { versions: VersionInfo[]; baseline?: string };
export interface FileData { path: string; content: string; hash: string; parsed?: YarnFile }

const HEADERS = { 'X-Story-Studio': '1', 'Content-Type': 'application/json' };

export class ApiError extends Error {
  constructor(message: string, public status: number, public detail?: any) { super(message); }
}

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(j.error ?? `요청 실패 (${r.status})`, r.status, j.detail);
  return j as T;
}

export const q = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined) as [string, string][]).toString();

/** 바깥에서 파일이 바뀌면 알려 준다. EventSource 는 머리글을 못 붙여서 fetch 로 읽는다. */
export function watchProject(root: string, onChange: (paths: string[]) => void): () => void {
  const ctrl = new AbortController();
  (async () => {
    while (!ctrl.signal.aborted) {
      try {
        const r = await fetch(`/api/events?${q({ root })}`, { headers: HEADERS, signal: ctrl.signal });
        const reader = r.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let k;
          while ((k = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, k); buf = buf.slice(k + 2);
            const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('');
            if (data) onChange(JSON.parse(data));
          }
        }
      } catch { /* 끊기면 잠시 뒤 다시 */ }
      if (!ctrl.signal.aborted) await new Promise((res) => setTimeout(res, 2000));
    }
  })();
  return () => ctrl.abort();
}
