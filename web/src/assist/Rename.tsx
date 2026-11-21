// 노드 이름 바꾸기: 새 이름 확인 → 바뀔 곳 미리 보기 → 확인하면 모든 대사 파일에 저장.
// 열린 파일은 저장 안 한 편집까지 반영하고, 저장은 기존 PUT /api/file(해시 확인)로 한다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, q, type FileData, type ProjectData, type YarnFile } from '../api';
import { checkNodeTitle, planRename, type RenamePlan } from '../../../src/rename';
import { useCursor } from '../prefs';
import { composing } from './Picker';

export interface RenameBuffer { path: string; content: string; saved: string; hash: string; eol: string }
export interface RenamedFile { path: string; content: string; hash: string }

interface Source { path: string; content: string; hash: string; eol: string; dirty: boolean }

const CONFIG = 'story-studio.json';
const norm = (raw: string) => ({ text: raw.replace(/\r\n?/gu, '\n'), eol: raw.includes('\r\n') ? '\r\n' : '\n' });

type Step =
  | { kind: 'edit' }
  | { kind: 'loading' }
  | { kind: 'preview'; to: string; plan: RenamePlan; sources: Map<string, Source> }
  | { kind: 'applying'; done: number; total: number }
  | { kind: 'failed'; text: string; done: string[] };

export function RenameDialog({ root, from, data, buffers, onClose, onApplied }: {
  root: string; from: string; data: ProjectData; buffers: Record<string, RenameBuffer>;
  onClose: () => void; onApplied: (files: RenamedFile[], to: string) => void;
}) {
  const [to, setTo] = useState(from);
  const [step, setStep] = useState<Step>({ kind: 'edit' });
  const inputRef = useRef<HTMLInputElement>(null);
  const titles = useMemo(() => data.nodes.map((n) => n.title), [data]);
  const error = checkNodeTitle(to, titles, from);
  const same = to.trim() === from;

  useEffect(() => { inputRef.current?.select(); }, []);

  async function gather(): Promise<Map<string, Source>> {
    const paths = new Set<string>(data.files.map((f) => f.path));
    for (const p of Object.keys(buffers)) if (p.endsWith('.yarn')) paths.add(p);
    paths.add(CONFIG);
    const out = new Map<string, Source>();
    await Promise.all([...paths].map(async (path) => {
      const b = buffers[path];
      if (b) { out.set(path, { path, content: b.content, hash: b.hash, eol: b.eol, dirty: b.content !== b.saved }); return; }
      const f = await api<FileData>('GET', `/api/file?${q({ root, path })}`);
      const n = norm(f.content);
      out.set(path, { path, content: n.text, hash: f.hash, eol: n.eol, dirty: false });
    }));
    return out;
  }

  const preview = async () => {
    if (error || same) return;
    setStep({ kind: 'loading' });
    try {
      const sources = await gather();
      const plan = planRename([...sources.values()], from, to.trim());
      setStep({ kind: 'preview', to: to.trim(), plan, sources });
    } catch (e) {
      setStep({ kind: 'failed', text: `파일을 읽지 못했습니다: ${(e as Error).message}`, done: [] });
    }
  };

  const apply = async (plan: RenamePlan, sources: Map<string, Source>, newTitle: string) => {
    const total = plan.files.length;
    setStep({ kind: 'applying', done: 0, total });
    // 1) 쓰기 전에 모두 확인: 그사이 바깥에서 바뀐 파일이 하나라도 있으면 아무것도 쓰지 않는다
    try {
      const changed: string[] = [];
      await Promise.all(plan.files.map(async (f) => {
        const now = await api<FileData>('GET', `/api/file?${q({ root, path: f.path })}`);
        if (now.hash !== sources.get(f.path)!.hash) changed.push(f.path);
      }));
      if (changed.length) {
        setStep({ kind: 'failed', text: `그사이 바깥에서 바뀐 파일이 있어 아무것도 바꾸지 않았습니다: ${changed.join(', ')}. 그 파일을 다시 불러온 뒤 해 보세요.`, done: [] });
        return;
      }
    } catch (e) {
      setStep({ kind: 'failed', text: `파일을 확인하지 못했습니다: ${(e as Error).message}`, done: [] });
      return;
    }
    // 2) 하나씩 저장. 충돌이 나면 그 자리에서 멈춘다
    const done: RenamedFile[] = [];
    for (const f of plan.files) {
      const s = sources.get(f.path)!;
      try {
        const r = await api<{ hash: string }>('PUT', '/api/file', { root, path: f.path, content: f.content.replace(/\n/gu, s.eol), hash: s.hash });
        done.push({ path: f.path, content: f.content, hash: r.hash });
        setStep({ kind: 'applying', done: done.length, total });
      } catch (e) {
        const why = e instanceof ApiError && e.status === 409 ? '그사이 바깥에서 바뀌었습니다' : (e as Error).message;
        if (done.length) onApplied(done, newTitle);
        setStep({ kind: 'failed', text: `${f.path} 에서 멈췄습니다(${why}). 나머지 파일은 바꾸지 않았습니다.`, done: done.map((d) => d.path) });
        return;
      }
    }
    onApplied(done, newTitle);
    onClose();
  };

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && step.kind !== 'applying') onClose(); }}>
      <div className="assist-dialog" role="dialog" aria-label="노드 이름 바꾸기"
        onKeyDown={(e) => { if (e.key === 'Escape' && step.kind !== 'applying') onClose(); }}>
        <div className="assist-dialog-head">
          <b>노드 이름 바꾸기</b>
          <span className="muted small">{from}</span>
        </div>

        {(step.kind === 'edit' || step.kind === 'loading') && <>
          <p className="assist-dialog-hint">새 이름을 적으면 이 노드의 title 줄과, 모든 대사 파일의 <code>{'<<jump>>'}</code> · <code>{'<<detour>>'}</code> · <code>visited("…")</code> 를 함께 바꿉니다. 먼저 바뀔 곳을 보여 드립니다.</p>
          <input ref={inputRef} autoFocus value={to} onChange={(e) => setTo(e.target.value)} placeholder="새 노드 이름"
            onKeyDown={(e) => { if (!composing(e) && e.key === 'Enter') preview(); }} />
          <div className={`assist-dialog-check ${error && !same ? 'bad' : ''}`}>
            {same ? '지금과 같은 이름입니다.' : error ?? '쓸 수 있는 이름입니다.'}
          </div>
          <div className="assist-dialog-actions">
            <button onClick={onClose}>그만두기</button>
            <button className="primary" disabled={!!error || same || step.kind === 'loading'} onClick={preview}>
              {step.kind === 'loading' ? '찾는 중…' : '바뀔 곳 보기'}
            </button>
          </div>
        </>}

        {step.kind === 'preview' && <PreviewList step={step} from={from}
          onBack={() => setStep({ kind: 'edit' })} onApply={() => apply(step.plan, step.sources, step.to)} />}

        {step.kind === 'applying' && <p className="assist-dialog-hint">저장하는 중… ({step.done}/{step.total})</p>}

        {step.kind === 'failed' && <>
          <div className="banner error assist-dialog-err">{step.text}</div>
          {step.done.length > 0 && <p className="assist-dialog-hint">이미 바꿔 저장한 파일: {step.done.join(', ')}</p>}
          <div className="assist-dialog-actions">
            <button onClick={() => setStep({ kind: 'edit' })}>처음으로</button>
            <button className="primary" onClick={onClose}>닫기</button>
          </div>
        </>}
      </div>
    </div>
  );
}

function PreviewList({ step, from, onBack, onApply }: {
  step: Extract<Step, { kind: 'preview' }>; from: string; onBack: () => void; onApply: () => void;
}) {
  const { plan, sources, to } = step;
  const dirty = plan.files.filter((f) => sources.get(f.path)?.dirty).map((f) => f.path);
  return <>
    <p className="assist-dialog-hint">
      <b>{from}</b> → <b>{to}</b> · 파일 {plan.files.length}개, {plan.changes.length}곳이 바뀝니다.
    </p>
    {dirty.length > 0 && <div className="banner external assist-dialog-err">저장하지 않은 편집이 있는 파일({dirty.join(', ')})은 그 편집까지 함께 저장됩니다.</div>}
    <div className="assist-preview">
      {plan.changes.map((c, i) => (
        <div key={i} className="assist-preview-row">
          <div className="assist-preview-where">{c.path}:{c.line}</div>
          <div className="assist-preview-before">{c.before.trim()}</div>
          <div className="assist-preview-after">{c.after.trim()}</div>
        </div>
      ))}
      {plan.changes.length === 0 && <p className="list-empty">바꿀 곳을 찾지 못했습니다.</p>}
    </div>
    <div className="assist-dialog-actions">
      <button onClick={onBack}>이름 다시 적기</button>
      <button className="primary" disabled={!plan.files.length} onClick={onApply}>이대로 바꾸고 저장</button>
    </div>
  </>;
}

/** 왼쪽 노드 목록에서 오른쪽 단추로 여는 작은 메뉴 */
export function NodeMenu({ x, y, title, onRename, onClose }: { x: number; y: number; title: string; onRename: () => void; onClose: () => void }) {
  useEffect(() => {
    const h = () => onClose();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', h);
    window.addEventListener('keydown', k);
    window.addEventListener('blur', h);
    return () => { window.removeEventListener('mousedown', h); window.removeEventListener('keydown', k); window.removeEventListener('blur', h); };
  }, [onClose]);
  return (
    <div className="assist-menu" style={{ left: x, top: y }} role="menu" onMouseDown={(e) => e.stopPropagation()}>
      <div className="assist-menu-title">{title}</div>
      <button role="menuitem" onClick={() => { onClose(); onRename(); }}>노드 이름 바꾸기…</button>
    </div>
  );
}

/** 문서 막대 단추: 커서가 든 노드의 이름을 바꾼다 */
export function RenameNodeButton({ parsed, onRename }: { parsed?: YarnFile; onRename: (title: string) => void }) {
  const cursor = useCursor();
  if (!parsed) return null;
  const line = cursor?.line ?? 1;
  const node = parsed.nodes.find((n) => line >= n.line && line <= n.endLine) ?? parsed.nodes.find((n) => n.line >= line) ?? parsed.nodes[parsed.nodes.length - 1];
  const ok = node && !node.title.startsWith('(');
  return (
    <button className="ghost small" disabled={!ok} onClick={() => ok && onRename(node.title)}
      title={ok ? `커서가 든 노드 "${node.title}" 의 이름을 바꿉니다. 이 노드로 넘어가는 줄도 모든 파일에서 함께 바뀝니다.` : '이름을 바꿀 노드가 없습니다'}>
      이름 바꾸기{ok ? `: ${node.title}` : ''}
    </button>
  );
}
