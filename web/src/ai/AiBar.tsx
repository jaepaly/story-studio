// 메모 탭 위쪽 'AI' 막대: 에이전트 고르기, 메모 모두 고르기, 덧붙임, 제안 받기·맡기기·이어 하기·복사.
// 그 아래 진행 패널(진행 줄, 경과 시간, 멈춤, 자세히)과 맡기기 결과 카드.
// 원고에 들어가는 글은 사용자가 고른 것뿐이다. 화면 문구도 "AI 가 고쳤다" 가 아니라 "후보" 로 쓴다.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, q, type DiffResult } from '../api';
import { Icon } from '../icons';
import type { NoteView } from '../notes/useNotes';
import type { AgentId, Job } from './api';
import { mockMode } from './api';
import { AGENT_LABEL, type AiState } from './useAi';
import './ai.css';

interface Props {
  ai: AiState;
  root: string;
  /** 지금 목록에 보이는 열린 메모('모두 고르기' 대상) */
  visibleOpen: NoteView[];
  notes: NoteView[];
  dirtyPaths: string[];
  onShowDiff: (versionId: string) => void;
  onOpen: (file: string, line: number) => void;
  onFocusNote: (id: string) => void;
  /** 되돌린 뒤(비교 화면을 보고 있으면 다시 그리기) */
  onReverted?: () => void;
}

export function AiBar({ ai, root, visibleOpen, notes, dirtyPaths, onShowDiff, onOpen, onFocusNote, onReverted }: Props) {
  const [confirmTask, setConfirmTask] = useState(false);
  const [copied, setCopied] = useState<string>();
  const n = ai.selected.size;
  const me = ai.agentState(ai.agent);
  const running = ai.current?.state === 'running';
  const allOn = visibleOpen.length > 0 && visibleOpen.every((x) => ai.selected.has(x.id));
  const need = n === 0 ? '먼저 아래 열린 메모를 골라 주세요' : undefined;
  const aiBlock = need ?? (running ? '앞 작업이 끝나면 보낼 수 있습니다' : !me.ok ? me.reason : undefined);

  return (
    <section className="ai-bar" aria-label="AI 에게 맡기기">
      <div className="ai-bar-top">
        <span className="ai-title"><Icon name="sparkle" size={14} />AI</span>
        {mockMode() && <span className="ai-mock" title="개발 확인용 가짜 응답입니다. 주소에 ?aimock=0 을 붙이면 끕니다.">가짜 응답</span>}
        <span className="grow" />
        <div className="ai-agents" role="radiogroup" aria-label="에이전트 고르기">
          {(['claude', 'codex'] as AgentId[]).map((id) => {
            const st = ai.agentState(id);
            return (
              <button key={id} role="radio" aria-checked={ai.agent === id}
                className={`${ai.agent === id ? 'on' : ''} ${st.ok ? '' : 'off'}`}
                title={st.ok ? `${AGENT_LABEL[id]} ${st.version ?? ''}`.trim() : `${AGENT_LABEL[id]}: ${st.reason}`}
                onClick={() => ai.setAgent(id)}>
                <span className={`ai-dot ${st.ok ? 'ok' : st.installed ? 'warn' : ''}`} aria-hidden="true" />{AGENT_LABEL[id]}
              </button>
            );
          })}
        </div>
      </div>

      {!ai.status && ai.statusErr && (
        <div className="ai-note err"><Icon name="error" size={13} /><span>{ai.statusErr} '복사' 는 됩니다.</span>
          <button className="small ghost" onClick={ai.refreshStatus}>다시 확인</button></div>
      )}
      {ai.status && !me.ok && (
        <div className="ai-note"><Icon name="info" size={13} /><span>{AGENT_LABEL[ai.agent]}: {me.reason}</span></div>
      )}

      <div className="ai-pickrow">
        <label className="ai-check">
          <input type="checkbox" checked={allOn} disabled={!visibleOpen.length}
            ref={(el) => { if (el) el.indeterminate = !allOn && visibleOpen.some((x) => ai.selected.has(x.id)); }}
            onChange={() => (allOn ? ai.selectOnly([...ai.selected].filter((id) => !visibleOpen.some((x) => x.id === id))) : ai.selectOnly([...new Set([...ai.selected, ...visibleOpen.map((x) => x.id)])]))} />
          {allOn ? '모두 풀기' : '모두 고르기'}
        </label>
        <span className="ai-count">{n ? <>메모 <b>{n}</b>개 고름</> : visibleOpen.length ? '고른 메모 없음' : '열린 메모 없음'}</span>
      </div>

      <input className="ai-extra" value={ai.extra} onChange={(e) => ai.setExtra(e.target.value)}
        placeholder="덧붙임 (선택) 예: 더 짧게, 파이몬 말투 살려서" aria-label="AI 에게 덧붙일 말"
        onKeyDown={(e) => { if (e.key === 'Enter' && !aiBlock) { e.preventDefault(); ai.start('suggest'); } }} />

      <div className="ai-actions">
        <button className="primary small" disabled={!!aiBlock || !!ai.busy} onClick={() => ai.start('suggest')}
          title={aiBlock ?? '메모마다 후보 줄 2~3개를 받습니다. 원고는 고른 후보만 바뀝니다'}>
          {ai.busy === 'suggest' ? <span className="spinner sm" /> : <Icon name="sparkle" size={13} />}제안 받기
        </button>
        <button className="small" disabled={!!aiBlock || !!ai.busy} onClick={() => setConfirmTask(true)}
          title={aiBlock ?? '큰 수정(분기 추가 등)을 맡깁니다. AI 가 파일을 직접 고칩니다'}>맡기기</button>
        <button className="small ghost" disabled={!!need || !me.installed || !!ai.busy} onClick={() => ai.handoff()}
          title={need ?? (!me.installed ? me.reason : ai.status?.orca.installed ? 'Orca 탭에 에이전트를 띄워 길게 주고받습니다' : '터미널 창에 에이전트를 띄워 길게 주고받습니다')}>
          <Icon name="terminal" size={13} />이어 하기
        </button>
        <button className="small ghost" disabled={!!need || ai.busy === 'copy'} onClick={async () => setCopied(await ai.copy())}
          title={need ?? '지시문을 클립보드에 복사합니다. AI 가 없어도 됩니다'}>
          <Icon name="copy" size={13} />복사
        </button>
      </div>

      {copied !== undefined && <CopyFallback text={copied} onClose={() => setCopied(undefined)} />}
      {ai.current && <JobPanel ai={ai} job={ai.current} root={root} notes={notes} onShowDiff={onShowDiff} onOpen={onOpen} onFocusNote={onFocusNote} onReverted={onReverted} dirtyPaths={dirtyPaths} />}
      {!ai.current && ai.suggestions.size > 0 && (
        <div className="ai-summary">
          <Icon name="sparkle" size={13} /><span>후보 남은 메모 <b>{ai.suggestions.size}</b></span>
          <span className="grow" />
          <button className="small ghost" onClick={() => onFocusNote([...ai.suggestions.keys()][0]!)}>보기</button>
          <button className="small ghost" onClick={ai.dismissAll}>모두 버리기</button>
        </div>
      )}

      {ai.askRegister && (
        <Confirm title="Orca 에 이 폴더를 등록할까요?" confirm="등록하고 열기" onClose={() => ai.setAskRegister(false)}
          onConfirm={() => ai.handoff('yes')}>
          <p>이 프로젝트 폴더가 Orca 에 아직 없습니다. 등록하면 Orca 왼쪽 목록에 이 폴더가 생기고, 그 안에 {AGENT_LABEL[ai.agent]} 탭이 열립니다.</p>
          <p className="muted">등록하지 않으려면 아래 '터미널 창으로'를 누르세요. 새 명령 창에서 같은 지시문으로 시작합니다.</p>
          <div style={{ marginTop: 8 }}><button className="small ghost" onClick={() => ai.handoff('no')}>터미널 창으로</button></div>
        </Confirm>
      )}

      {confirmTask && (
        <Confirm title="AI 에게 맡길까요?" confirm="맡기기" onClose={() => setConfirmTask(false)}
          disabled={dirtyPaths.length > 0}
          onConfirm={async () => { if (await ai.start('task')) setConfirmTask(false); }}>
          <p>보내기 전 판을 저장하고 AI 가 파일을 직접 고칩니다. 끝나면 바뀐 곳을 비교 화면에서 보고, 노드마다 되돌릴 수 있습니다.</p>
          <p className="muted">메모 {n}개 · {AGENT_LABEL[ai.agent]}{ai.extra.trim() ? ` · 덧붙임 「${ai.extra.trim()}」` : ''}</p>
          {dirtyPaths.length > 0 && (
            <div className="ai-note err"><Icon name="alert" size={13} /><span>저장하지 않은 파일이 있습니다: {dirtyPaths.join(', ')}. 먼저 저장하세요(Ctrl+S).</span></div>
          )}
        </Confirm>
      )}
    </section>
  );
}

/** 클립보드에 못 넣었을 때: 글을 보이고 골라 두어 Ctrl+C 로 복사하게 */
function CopyFallback({ text, onClose }: { text: string; onClose: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <div className="ai-copy">
      <div className="ai-copy-head"><b>클립보드에 넣지 못했습니다</b><span className="grow" /><button className="icon-btn tiny" onClick={onClose} aria-label="닫기"><Icon name="x" size={12} /></button></div>
      <p className="muted">아래 글이 골라져 있습니다. <kbd>Ctrl C</kbd> 로 복사하세요.</p>
      <textarea ref={ref} readOnly value={text} rows={7} aria-label="복사할 지시문" onKeyDown={(e) => e.key === 'Escape' && onClose()} />
    </div>
  );
}

const STATE_LABEL: Record<Job['state'], string> = { running: '하는 중', done: '끝남', failed: '실패', cancelled: '멈춤' };

function Elapsed({ job }: { job: Job }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (job.state !== 'running') return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [job.state]);
  const end = job.endedAt ? Date.parse(job.endedAt) : Date.now();
  const s = Math.max(0, Math.round((end - Date.parse(job.startedAt)) / 1000));
  return <span className="ai-elapsed" aria-label={`경과 ${s}초`}>{s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`}</span>;
}

function JobPanel({ ai, job, root, notes, onShowDiff, onOpen, onFocusNote, onReverted, dirtyPaths }: {
  ai: AiState; job: Job; root: string; notes: NoteView[]; dirtyPaths: string[];
  onShowDiff: (v: string) => void; onOpen: (f: string, l: number) => void; onFocusNote: (id: string) => void; onReverted?: () => void;
}) {
  const info = job.events.filter((e) => e.level !== 'raw');
  const raw = job.events;
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [info.length]);
  const kind = job.kind === 'suggest' ? '제안 받기' : '맡기기';
  const nCands = job.suggestions?.reduce((s, x) => s + x.candidates.length, 0) ?? 0;

  return (
    <div className={`ai-job st-${job.state}`} aria-live="polite">
      <div className="ai-job-head">
        {job.state === 'running' ? <span className="spinner sm" /> : <Icon name={job.state === 'done' ? 'check' : job.state === 'failed' ? 'error' : 'stop'} size={13} />}
        <b>{kind}</b><span className="ai-job-state">{STATE_LABEL[job.state]}</span>
        <span className="grow" />
        <Elapsed job={job} />
        {job.state === 'running'
          ? <button className="small" onClick={ai.cancel} disabled={ai.busy === 'cancel'} aria-label="작업 멈추기"><Icon name="stop" size={11} />멈춤</button>
          : <button className="icon-btn tiny" onClick={ai.closeCurrent} title="닫기 (후보는 메모 카드에 남습니다)" aria-label="진행 패널 닫기"><Icon name="x" size={12} /></button>}
      </div>

      <div className="ai-job-meta">{AGENT_LABEL[job.agent]} · 메모 {job.noteIds.length}개{job.kind === 'task' && job.state === 'running' ? ' · AI 가 파일을 고치는 중' : ''}</div>
      {(job.state === 'running' || info.length > 0) && job.state !== 'done' && (
        <ol className="ai-events" ref={listRef}>
          {info.map((e, i) => <li key={i} className={e.level}>{e.level === 'error' && <Icon name="error" size={12} />}{e.text}</li>)}
          {info.length === 0 && <li className="muted">보내는 중…</li>}
        </ol>
      )}
      {job.state === 'failed' && <div className="ai-fail" role="alert"><b>실패:</b> {job.error ?? info.filter((e) => e.level === 'error').pop()?.text ?? '이유를 받지 못했습니다'}</div>}

      {job.state === 'done' && job.kind === 'suggest' && (
        <div className="ai-done">
          {nCands ? <>후보 {nCands}개를 메모 {job.suggestions?.filter((s) => s.candidates.length).length}개 카드에 붙였습니다. 골라 넣기 전에는 원고가 바뀌지 않습니다.</> : 'AI 가 후보를 내지 않았습니다. 메모 카드의 말을 확인하세요.'}
          {job.suggestions?.[0] && <button className="small ghost" onClick={() => onFocusNote(job.suggestions![0]!.noteId)}>첫 카드로</button>}
        </div>
      )}
      {job.state === 'done' && job.kind === 'task' && job.task && (
        <TaskResultCard ai={ai} job={job} root={root} notes={notes} onShowDiff={onShowDiff} onOpen={onOpen} onReverted={onReverted} dirtyPaths={dirtyPaths} />
      )}

      {raw.length > 0 && (
        <details className="ai-raw">
          <summary>자세히 <span className="muted">({raw.length}줄)</span></summary>
          <pre>{raw.map((e) => `${e.at.slice(11, 19)} ${e.level.padEnd(5)} ${e.text}`).join('\n')}</pre>
        </details>
      )}
    </div>
  );
}

function TaskResultCard({ ai, job, root, notes, onShowDiff, onOpen, onReverted, dirtyPaths }: {
  ai: AiState; job: Job; root: string; notes: NoteView[]; dirtyPaths: string[];
  onShowDiff: (v: string) => void; onOpen: (f: string, l: number) => void; onReverted?: () => void;
}) {
  const t = job.task!;
  const [diff, setDiff] = useState<DiffResult>();
  const [diffErr, setDiffErr] = useState<string>();
  const [ask, setAsk] = useState<{ file: string; node?: string }>();
  const [again, setAgain] = useState('');
  const [againErr, setAgainErr] = useState<string>();
  const [reverted, setReverted] = useState<Set<string>>(() => new Set());
  const loadDiff = useMemo(() => async () => {
    try { setDiffErr(undefined); setDiff(await api<DiffResult>('GET', `/api/diff?${q({ root, from: t.versionId })}`)); }
    catch (e) { setDiffErr((e as Error).message); }
  }, [root, t.versionId]);
  useEffect(() => { loadDiff(); }, [loadDiff]);

  const label = (id: string) => {
    const n = notes.find((x) => x.id === id);
    return n ? `${n.node ?? n.file.split('/').pop()} · ${n.file.split('/').pop()}:${n.resolved.line}` : id;
  };
  const changedNodes = (diff?.nodes ?? []).filter((x) => t.changedFiles.includes(x.file) || (x.oldFile && t.changedFiles.includes(x.oldFile)));
  const changedOther = (diff?.otherFiles ?? []).filter((x) => t.changedFiles.includes(x.file));
  const keyOf = (file: string, node?: string) => `${file}#${node ?? ''}`;
  const resend = () => {
    if (dirtyPaths.length) { setAgainErr(`저장하지 않은 파일이 있습니다: ${dirtyPaths.join(', ')}. 먼저 저장하세요.`); return; }
    setAgainErr(undefined);
    ai.start('task', { noteIds: job.noteIds, extra: again, resumeJob: job.id }).then((ok) => ok && setAgain(''));
  };

  return (
    <div className="ai-task">
      <div className="ai-task-row">
        <span className="ai-sub">바뀐 파일 {t.changedFiles.length}개</span>
        <span className="grow" />
        <button className="small" onClick={() => onShowDiff(t.versionId)} title={`맡기기 전 판(${t.versionId})과 지금을 비교합니다`}><Icon name="diff" size={13} />비교 화면에서 보기</button>
      </div>

      {t.outsideNotes.length > 0 && (
        <div className="ai-outside" role="alert">
          <div className="ai-outside-head"><Icon name="alert" size={13} /><b>메모 밖 수정 {t.outsideNotes.length}곳</b><span className="muted">메모하지 않은 줄입니다. 꼭 확인하세요.</span></div>
          {t.outsideNotes.map((o, i) => (
            <button key={i} className="ai-outside-line" onClick={() => onOpen(o.file, o.line)} title="쓰기 화면에서 이 줄 열기">
              <span className="ai-where">{o.file.split('/').pop()}:{o.line}</span><span className="ai-line">{o.text}</span>
            </button>
          ))}
        </div>
      )}

      {t.replies.length > 0 && (
        <div className="ai-replies">
          <span className="ai-sub">메모별 AI 답</span>
          {t.replies.map((r) => (
            <div key={r.noteId} className="ai-reply"><div className="ai-where">{label(r.noteId)}</div><div>{r.text}</div></div>
          ))}
        </div>
      )}

      <div className="ai-nodes">
        <span className="ai-sub">노드별 되돌리기</span>
        {!diff && !diffErr && <div className="muted small"><span className="spinner sm" /> 바뀐 노드를 찾는 중…</div>}
        {diffErr && <div className="ai-note err"><Icon name="error" size={13} /><span>바뀐 노드를 읽지 못했습니다: {diffErr}</span><button className="small ghost" onClick={loadDiff}>다시</button></div>}
        {diff && changedNodes.length + changedOther.length === 0 && <div className="muted small">맡기기 전 판과 지금이 같습니다.</div>}
        {changedNodes.map((x) => (
          <div key={x.file + x.title} className="ai-node">
            <span className="ai-node-name" title={x.file}>{x.title}</span><span className="ai-where">{x.file.split('/').pop()}</span>
            <span className="grow" />
            {reverted.has(keyOf(x.file, x.title))
              ? <span className="ai-reverted"><Icon name="check" size={12} />되돌림</span>
              : <button className="small ghost" disabled={ai.busy === 'revert'} onClick={() => setAsk({ file: x.file, node: x.title })}><Icon name="undo" size={12} />되돌리기</button>}
          </div>
        ))}
        {changedOther.map((x) => (
          <div key={x.file} className="ai-node">
            <span className="ai-node-name">{x.file.split('/').pop()}</span><span className="ai-where">파일 전체</span>
            <span className="grow" />
            {reverted.has(keyOf(x.file))
              ? <span className="ai-reverted"><Icon name="check" size={12} />되돌림</span>
              : <button className="small ghost" disabled={ai.busy === 'revert'} onClick={() => setAsk({ file: x.file })}><Icon name="undo" size={12} />되돌리기</button>}
          </div>
        ))}
      </div>

      <div className="ai-again">
        <input value={again} onChange={(e) => setAgain(e.target.value)} placeholder="다시 요청 (예: 분기 하나 더)" aria-label="다시 요청할 말"
          onKeyDown={(e) => { if (e.key === 'Enter' && again.trim()) { e.preventDefault(); resend(); } }} />
        <button className="small" disabled={!again.trim() || !!ai.busy}
          onClick={resend}
          title="같은 대화를 이어 같은 메모로 다시 맡깁니다"><Icon name="send" size={12} />다시 요청</button>
      </div>
      {againErr && <div className="ai-note err"><Icon name="alert" size={13} /><span>{againErr}</span></div>}

      {ask && (
        <Confirm title={ask.node ? `${ask.node} 노드를 되돌릴까요?` : `${ask.file} 를 되돌릴까요?`} confirm="되돌리기" danger
          onClose={() => setAsk(undefined)}
          onConfirm={async () => {
            if (await ai.revert(t.versionId, ask.file, ask.node)) { setReverted((s) => new Set(s).add(keyOf(ask.file, ask.node))); setAsk(undefined); loadDiff(); onReverted?.(); }
          }}>
          <p>{ask.node ? '이 노드를' : '이 파일을'} 맡기기 전 판({t.versionId})으로 되돌립니다. 그 뒤에 직접 고친 글도 함께 돌아갑니다.</p>
          <p className="muted">판은 지우지 않으니, 필요하면 '판' 에서 다시 비교할 수 있습니다.</p>
        </Confirm>
      )}
    </div>
  );
}

/** 화면 안 확인 상자(브라우저 confirm() 대신). Esc·바깥 누르기로 닫고, 열리면 확인 단추에 포커스 */
export function Confirm({ title, children, confirm, danger, disabled, onConfirm, onClose }: {
  title: string; children: ReactNode; confirm: string; danger?: boolean; disabled?: boolean; onConfirm: () => Promise<void> | void; onClose: () => void;
}) {
  const [working, setWorking] = useState(false);
  const ok = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { (disabled ? cancel : ok).current?.focus(); }, [disabled]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !working) onClose(); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && !working) { e.stopPropagation(); onClose(); } }}>
      <div className="ai-confirm" role="alertdialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        <div className="ai-confirm-body">{children}</div>
        <div className="ai-confirm-actions">
          <button ref={cancel} className="ghost" onClick={onClose} disabled={working}>그만두기</button>
          <button ref={ok} className={danger ? 'danger' : 'primary'} disabled={disabled || working}
            onClick={async () => { setWorking(true); try { await onConfirm(); } finally { setWorking(false); } }}>
            {working && <span className="spinner sm" />}{confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
