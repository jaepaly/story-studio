// AI 연결 서버 호출(약속: src/ai/types.ts). 얇게 감싸기만 한다.
// 개발 확인용 가짜 응답(mock.ts)은 주소에 ?aimock=1 을 붙였을 때만 켜진다(?aimock=0 으로 끔).
// 켠 값은 이 브라우저 localStorage('ss.aimock')에 남아, 프로젝트를 열며 주소가 바뀌어도 이어진다.
import { api, q } from '../api';
import type {
  AiStatus, ApplyRequest, HandoffRequest, HandoffResult, Job, JobEvent, RevertRequest, SuggestRequest, TaskRequest,
} from '../../../src/ai/types';

export type * from '../../../src/ai/types';

const HEADERS = { 'X-Story-Studio': '1' };
const MOCK_KEY = 'ss.aimock';

(function readFlag() {
  try {
    const v = new URLSearchParams(location.search).get('aimock');
    if (v === null) return;
    if (v === '0' || v === 'off') localStorage.removeItem(MOCK_KEY);
    else localStorage.setItem(MOCK_KEY, v === '' ? '1' : v);
  } catch { /* 무시 */ }
})();

/** 가짜 응답 모드인지. '1' 기본, 'noai' AI 없음, 'fail' 작업이 실패함 */
export function mockMode(): string | undefined {
  try { return localStorage.getItem(MOCK_KEY) ?? undefined; } catch { return undefined; }
}

// 가짜 응답은 켰을 때만 불러온다(실제 사용 때는 내려받지도 않음)
type Mock = typeof import('./mock');
let mockMod: Promise<Mock> | undefined;
const mock = () => (mockMod ??= import('./mock'));

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  if (mockMode()) return (await mock()).handle(method, url, body) as Promise<T>;
  return api<T>(method, url, body);
}

export const aiApi = {
  status: () => call<AiStatus>('GET', '/api/ai/status'),
  suggest: (b: SuggestRequest) => call<{ job: string }>('POST', '/api/ai/suggest', b),
  task: (b: TaskRequest) => call<{ job: string }>('POST', '/api/ai/task', b),
  job: (id: string, since?: number) => call<Job>('GET', `/api/ai/job?${q({ id, since: since === undefined ? undefined : String(since) })}`),
  cancel: (id: string) => call<Job>('POST', '/api/ai/cancel', { id }),
  apply: (b: ApplyRequest) => call<{ hash: string }>('POST', '/api/ai/apply', b),
  revert: (b: RevertRequest) => call<{ files: string[] }>('POST', '/api/ai/revert', b),
  handoff: (b: HandoffRequest) => call<HandoffResult>('POST', '/api/ai/handoff', b),
  prompt: (root: string, noteIds: string[]) => call<{ prompt: string }>('POST', '/api/ai/prompt', { root, noteIds }),
};

/** 같은 일을 두 번 받지 않도록 비교하는 열쇠(다시 이을 때 서버가 처음부터 보내도 괜찮게) */
export const eventKey = (e: JobEvent) => `${e.at}|${e.level}|${e.text}`;

/**
 * 작업 진행을 따라간다. SSE(/api/ai/stream)로 받고, 끊기면 GET /api/ai/job?since= 로 빈 곳을 메운 뒤 다시 잇는다.
 * EventSource 는 머리글을 못 붙여서 fetch 로 읽는다(../api.ts watchProject 와 같은 방식).
 * known: 이미 받은 events(같은 것은 다시 알리지 않는다). 돌려준 함수를 부르면 그만 따라간다.
 */
export function followJob(id: string, known: JobEvent[], on: { event: (e: JobEvent) => void; end: (job: Job) => void; lost?: (msg: string) => void }): () => void {
  const ctrl = new AbortController();
  const seen = new Set(known.map(eventKey));
  let count = seen.size;
  let ended = false;
  const finish = (job: Job) => { if (ended) return; ended = true; ctrl.abort(); on.end(job); };
  const push = (e: JobEvent) => { const k = eventKey(e); if (seen.has(k)) return; seen.add(k); count++; on.event(e); };

  (async () => {
    if (mockMode()) {
      (await mock()).follow(id, count, push, finish, ctrl.signal);
      return;
    }
    let fails = 0;
    while (!ctrl.signal.aborted && !ended) {
      try {
        const r = await fetch(`/api/ai/stream?${q({ id, since: String(count) })}`, { headers: HEADERS, signal: ctrl.signal });
        if (!r.ok || !r.body) throw new Error(`stream ${r.status}`);
        fails = 0;
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true }).replace(/\r\n/gu, '\n');
          let k;
          while ((k = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, k); buf = buf.slice(k + 2);
            const lines = chunk.split('\n');
            const ev = lines.find((l) => l.startsWith('event:'))?.slice(6).trim();
            const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /u, '')).join('\n');
            if (!data) continue;
            const v = JSON.parse(data);
            if (ev === 'end') { finish(v as Job); return; }
            push(v as JobEvent);
          }
        }
      } catch { if (ctrl.signal.aborted) return; fails++; }
      // 끊김: 빈 곳을 메우고, 끝났으면 거기서 마친다
      try {
        const j = await aiApi.job(id, count);
        for (const e of j.events) push(e);
        if (j.state !== 'running') { finish(j); return; }
      } catch (e) {
        if (fails >= 3) on.lost?.((e as Error).message);
      }
      await new Promise((res) => setTimeout(res, Math.min(1000 * 2 ** Math.min(fails, 3), 8000)));
    }
  })();
  return () => ctrl.abort();
}
