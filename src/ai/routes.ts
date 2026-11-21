// 서버 API: AI 연결. 약속은 src/ai/types.ts. server.ts 의 경로 검사 함수를 받아 쓴다.

import type http from 'node:http';
import { loadConfig, loadProject } from '../project.js';
import { applyNoteOp, NotesError } from '../notesStore.js';
import { getAiStatus } from './agents.js';
import { buildContext } from './context.js';
import { applyLine, EditError, revertFromVersion } from './edit.js';
import { launchHandoff, NeedsOrcaRegister } from './handoff.js';
import { copyPrompt, handoffPrompt } from './prompts.js';
import { cancelJob, getJob, JobError, startJob, subscribeJob } from './runner.js';
import type { AgentId, ApplyRequest, HandoffRequest, Job, RevertRequest, SuggestRequest, TaskRequest } from './types.js';

interface Deps {
  projectRoot: (raw: unknown) => string;
  inside: (root: string, rel: unknown) => string;
  HttpError: new (status: number, message: string, body?: unknown) => Error;
}

type Handler = (q: URLSearchParams, body: any, res: http.ServerResponse) => unknown;

function relPath(raw: unknown): string {
  return String(raw ?? '').split(/[\\/]+/u).filter((p) => p && p !== '.').join('/');
}

function noteIdsOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [];
}

function agentOf(v: unknown): AgentId {
  return v === 'codex' ? 'codex' : 'claude';
}

/** 화면에 보낼 때 events 를 since 번째부터 자른다 */
function jobView(job: Job, since?: number): Job {
  return since && since > 0 ? { ...job, events: job.events.slice(since) } : job;
}

export function aiRoutes({ projectRoot, inside, HttpError }: Deps): Record<string, Handler> {
  const wrap = <T>(f: () => T): T => {
    try { return f(); } catch (e) {
      if (e instanceof JobError || e instanceof EditError || e instanceof NotesError) throw new HttpError(e.status, e.message, (e as { detail?: unknown }).detail);
      throw e;
    }
  };

  return {
    'GET /api/ai/status': (q) => getAiStatus({ fresh: !!q.get('fresh') }),

    'POST /api/ai/suggest': (_q, b: SuggestRequest) => {
      const root = projectRoot(b.root);
      return wrap(() => ({ job: startJob('suggest', { root, agent: agentOf(b.agent), noteIds: noteIdsOf(b.noteIds), extra: typeof b.extra === 'string' ? b.extra : undefined, resumeJob: typeof b.resumeJob === 'string' ? b.resumeJob : undefined }).id }));
    },

    'POST /api/ai/task': (_q, b: TaskRequest) => {
      const root = projectRoot(b.root);
      return wrap(() => ({ job: startJob('task', { root, agent: agentOf(b.agent), noteIds: noteIdsOf(b.noteIds), extra: typeof b.extra === 'string' ? b.extra : undefined, resumeJob: typeof b.resumeJob === 'string' ? b.resumeJob : undefined }).id }));
    },

    'GET /api/ai/job': (q) => wrap(() => jobView(getJob(q.get('id') ?? ''), Number(q.get('since') ?? 0))),

    /** SSE: data: JobEvent 를 하나씩, 끝나면 event: end + data: Job. 이미 끝난 작업이면 바로 end */
    'GET /api/ai/stream': (q, _b, res) => {
      const id = q.get('id') ?? '';
      const job = wrap(() => getJob(id));
      const since = Math.max(0, Number(q.get('since') ?? 0) || 0);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': 연결됨\n\n');
      for (const ev of job.events.slice(since)) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      const end = () => { res.write(`event: end\ndata: ${JSON.stringify(getJob(id))}\n\n`); res.end(); };
      if (job.state !== 'running') { end(); return undefined; }
      const ping = setInterval(() => res.write(': 살아 있음\n\n'), 20_000);
      const off = subscribeJob(id, (ev) => {
        if (ev) res.write(`data: ${JSON.stringify(ev)}\n\n`);
        else { clearInterval(ping); end(); }
      });
      res.on('close', () => { clearInterval(ping); off(); });
      return undefined;
    },

    'POST /api/ai/cancel': (_q, b) => wrap(() => cancelJob(String(b.id ?? ''))),

    'POST /api/ai/apply': (_q, b: ApplyRequest) => {
      const root = projectRoot(b.root);
      const file = relPath(b.file);
      const abs = inside(root, file);
      return wrap(() => {
        const line = Math.floor(Number(b.line));
        if (!Number.isFinite(line) || line < 1) throw new EditError(400, '줄 번호가 올바르지 않습니다.');
        const r = applyLine(abs, line, String(b.original ?? ''), String(b.text ?? ''));
        // 줄은 이미 바뀌었으므로 메모 쪽 실패는 응답에 알리기만 한다
        let noteError: string | undefined;
        if (typeof b.noteId === 'string' && b.noteId) {
          try {
            const config = loadConfig(root);
            applyNoteOp(root, config, { op: 'reply', id: b.noteId, text: `후보로 고침: ${r.newLine.trim()}`, author: '사용자' });
            applyNoteOp(root, config, { op: 'status', id: b.noteId, status: '반영됨' });
          } catch (e) { noteError = (e as Error).message; }
        }
        return { hash: r.hash, ...(noteError ? { noteError } : {}) };
      });
    },

    'POST /api/ai/revert': (_q, b: RevertRequest) => {
      const root = projectRoot(b.root);
      const file = relPath(b.file);
      const abs = inside(root, file);
      return wrap(() => {
        revertFromVersion(loadProject(root), abs, file, String(b.versionId ?? ''), typeof b.node === 'string' && b.node ? b.node : undefined);
        return { files: [file] };
      });
    },

    'POST /api/ai/handoff': async (_q, b: HandoffRequest) => {
      const root = projectRoot(b.root);
      const prompt = wrap(() => {
        const ctx = buildContext(root, noteIdsOf(b.noteIds));
        if (!ctx.items.length) throw new JobError(400, '넘길 메모가 없습니다.');
        const from = typeof b.fromJob === 'string' && b.fromJob ? getJob(b.fromJob) : undefined;
        return handoffPrompt(ctx, from);
      });
      const reg = b.orcaRegister === 'yes' || b.orcaRegister === 'no' ? b.orcaRegister : undefined;
      try { return await launchHandoff(agentOf(b.agent), root, prompt, reg); } catch (e) {
        if (e instanceof NeedsOrcaRegister) throw new HttpError(428, e.message, { needsRegister: true, root, prompt });
        throw new HttpError(502, `${(e as Error).message} 지시문은 복사해서 붙여 넣으세요.`, { prompt });
      }
    },

    'POST /api/ai/prompt': (_q, b) => {
      const root = projectRoot(b.root);
      return wrap(() => {
        const ctx = buildContext(root, noteIdsOf(b.noteIds));
        if (!ctx.items.length) throw new JobError(400, `넘길 메모가 없습니다. ${ctx.skipped.map((s) => `${s.noteId}: ${s.reason}`).join(' / ')}`);
        return { prompt: copyPrompt(ctx) };
      });
    },
  };
}
