// 내보내기 창: 대사표(xlsx)·대본(html·docx·pdf)을 만들어 내려받고, 원하면 프로젝트 안에도 남긴다.
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, q, type ProjectData } from './api';
import type { ExportFormat, ExportInfo, ExportOptions } from '../../src/export/types';
import { usePersistent } from './prefs';
import './export.css';

type Scope = 'all' | 'file' | 'nodes';

const FORMATS: { id: ExportFormat; name: string; hint: string }[] = [
  { id: 'xlsx', name: '대사표 (xlsx)', hint: '한 줄에 대사 하나. 화자·조건·연출·태그 칸, 인물·변수 시트' },
  { id: 'docx', name: '대본 (docx)', hint: 'Word 에서 고친 뒤 PDF 로' },
  { id: 'html', name: '대본 (html)', hint: '브라우저에서 열어 인쇄(PDF로 저장)' },
  { id: 'pdf', name: '대본 (pdf)', hint: 'Chrome·Edge 로 바로 만든 A4 PDF' },
];

interface Saved { format: ExportFormat; name: string; saved?: string; error?: string; ids?: number }

interface Props {
  root: string;
  data: ProjectData;
  current?: string;
  activeNode?: string;
  /** 저장하지 않은 편집(경로 → 내용). 내보내기에 반영한다 */
  overrides: Record<string, string>;
  onClose: () => void;
}

const DownloadIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 4v11M7 10l5 5 5-5" /><path d="M5 20h14" />
  </svg>
);

export function ExportButton({ onClick }: { onClick: () => void }) {
  return <button className="icon-btn" onClick={onClick} title="내보내기: 대사표(xlsx)·대본(docx·html·pdf)" aria-label="내보내기"><DownloadIcon /></button>;
}

export function ExportDialog({ root, data, current, activeNode, overrides, onClose }: Props) {
  const yarnFiles = data.files;
  const currentYarn = current?.endsWith('.yarn') ? current : undefined;
  const [scope, setScope] = useState<Scope>(currentYarn ? 'file' : 'all');
  const [picked, setPicked] = useState<Set<string>>(() => new Set(activeNode ? [activeNode] : []));
  const [formats, setFormats] = usePersistent<ExportFormat[]>('ss.export.formats', ['xlsx', 'docx']);
  const [opt, setOpt] = usePersistent<Required<Pick<ExportOptions, 'includeComments' | 'includePlaceholders' | 'titlePage' | 'pageBreak' | 'showTags'>>>(
    'ss.export.options', { includeComments: false, includePlaceholders: true, titlePage: true, pageBreak: 'file', showTags: false });
  const [save, setSave] = usePersistent('ss.export.save', false);
  const [folder, setFolder] = useState('');
  const [info, setInfo] = useState<ExportInfo>();
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Saved[]>([]);
  const [err, setErr] = useState('');

  useEffect(() => {
    api<ExportInfo>('GET', `/api/export/info?${q({ root })}`).then((i) => { setInfo(i); setFolder(i.folder); }).catch((e) => setErr((e as Error).message));
  }, [root]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  // 줄 ID 붙이기: 대사표에만, 저장 안 한 대사 파일이 있으면 하지 않는다(원고 파일에 쓰기 때문)
  const dirtyYarn = Object.keys(overrides).some((k) => k.endsWith('.yarn'));
  const [lineIds, setLineIds] = usePersistent('ss.export.lineIds', true);
  const options: ExportOptions = useMemo(() => ({
    ...opt,
    lineIds: lineIds && !dirtyYarn,
    files: scope === 'file' && currentYarn ? [currentYarn] : undefined,
    nodes: scope === 'nodes' ? [...picked] : undefined,
  }), [opt, scope, currentYarn, picked, lineIds, dirtyYarn]);

  const scopeCount = useMemo(() => {
    if (scope === 'all') return data.nodes.length;
    if (scope === 'file') return data.nodes.filter((n) => n.file === currentYarn).length;
    return picked.size;
  }, [scope, data.nodes, currentYarn, picked]);

  const usable = formats.filter((f) => f !== 'pdf' || info?.browser);
  const canRun = !busy && scopeCount > 0 && usable.length > 0;

  async function request(format: ExportFormat, withSave: boolean): Promise<{ blob: Blob; name: string; saved?: string; ids: number }> {
    const r = await fetch('/api/export', {
      method: 'POST',
      headers: { 'X-Story-Studio': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, format, options, overrides, save: withSave, folder }),
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new ApiError(j.error ?? `내보내기 실패 (${r.status})`, r.status);
    }
    const name = decodeURIComponent(r.headers.get('X-File-Name') ?? `export.${format}`);
    const saved = r.headers.get('X-Saved-Path');
    return { blob: await r.blob(), name, saved: saved ? decodeURIComponent(saved) : undefined, ids: Number(r.headers.get('X-Line-Ids-Added') ?? 0) };
  }

  async function run() {
    setBusy(true); setErr(''); setResults([]);
    const out: Saved[] = [];
    // 대사표를 먼저 만들어 줄 ID 가 붙은 원고로 다른 형식도 만든다
    for (const f of [...usable].sort((a, b) => Number(b === 'xlsx') - Number(a === 'xlsx'))) {
      try {
        const { blob, name, saved, ids } = await request(f, save);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        out.push({ format: f, name, saved, ids });
      } catch (e) {
        out.push({ format: f, name: '', error: (e as Error).message });
      }
      setResults([...out]);
    }
    setBusy(false);
  }

  /** html 대본을 새 탭으로 열어 인쇄 미리보기 */
  async function preview() {
    const w = window.open('', '_blank'); // 팝업 차단을 피하려고 누른 즉시 연다
    try {
      const { blob } = await request('html', false);
      const url = URL.createObjectURL(blob);
      if (w) w.location.href = url; else window.open(url, '_blank');
    } catch (e) {
      w?.close();
      setErr((e as Error).message);
    }
  }

  const toggleFormat = (f: ExportFormat) => setFormats((fs) => (fs.includes(f) ? fs.filter((x) => x !== f) : [...fs, f]));
  const toggleNode = (t: string) => setPicked((s) => { const n = new Set(s); if (n.has(t)) n.delete(t); else n.add(t); return n; });
  const toggleFile = (path: string, on: boolean) => setPicked((s) => {
    const n = new Set(s);
    for (const nd of data.nodes) if (nd.file === path) { if (on) n.add(nd.title); else n.delete(nd.title); }
    return n;
  });
  const dirty = Object.keys(overrides).length;

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="export-dialog" role="dialog" aria-label="내보내기" onMouseDown={(e) => e.stopPropagation()}>
        <div className="ex-head">
          <b>내보내기</b>
          <span>{data.config.이름}</span>
          <button className="icon-btn tiny" onClick={onClose} title="닫기 (Esc)" aria-label="닫기">✕</button>
        </div>

        <div className="ex-body">
          <fieldset>
            <legend>범위</legend>
            <label><input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} />전체 <small>노드 {data.nodes.length}</small></label>
            <label className={currentYarn ? '' : 'off'}><input type="radio" disabled={!currentYarn} checked={scope === 'file'} onChange={() => setScope('file')} />지금 파일 <small>{currentYarn ?? '열린 대사 파일 없음'}</small></label>
            <label><input type="radio" checked={scope === 'nodes'} onChange={() => setScope('nodes')} />노드 골라서 <small>{picked.size}개 고름</small></label>
            {scope === 'nodes' && (
              <div className="ex-nodes">
                {yarnFiles.map((f) => {
                  const all = f.nodes.length > 0 && f.nodes.every((t) => picked.has(t));
                  return (
                    <div key={f.path} className="ex-file">
                      <label className="ex-file-name"><input type="checkbox" checked={all} onChange={(e) => toggleFile(f.path, e.target.checked)} />{f.path}</label>
                      {f.nodes.map((t) => (
                        <label key={t} className="ex-node"><input type="checkbox" checked={picked.has(t)} onChange={() => toggleNode(t)} />{t}</label>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </fieldset>

          <fieldset>
            <legend>형식</legend>
            {FORMATS.map((f) => {
              const off = f.id === 'pdf' && info && !info.browser;
              return (
                <label key={f.id} className={off ? 'off' : ''} title={off ? 'Chrome·Edge 를 찾지 못했습니다. html 을 열어 인쇄(PDF로 저장)하세요.' : f.hint}>
                  <input type="checkbox" disabled={!!off} checked={formats.includes(f.id) && !off} onChange={() => toggleFormat(f.id)} />
                  {f.name} <small>{off ? '브라우저를 찾지 못함 — html 을 인쇄하세요' : f.hint}</small>
                </label>
              );
            })}
          </fieldset>

          <fieldset>
            <legend>넣을 것</legend>
            <label><input type="checkbox" checked={opt.includePlaceholders} onChange={(e) => setOpt({ ...opt, includePlaceholders: e.target.checked })} />임시 줄 <small>"(임시 자리)"·TODO 가 든 줄. 넣으면 노란 바탕으로 칠함</small></label>
            <label><input type="checkbox" checked={opt.includeComments} onChange={(e) => setOpt({ ...opt, includeComments: e.target.checked })} />// 주석 <small>대본에는 회색 줄로, 대사표에는 비고 칸에</small></label>
            <label><input type="checkbox" checked={opt.showTags} onChange={(e) => setOpt({ ...opt, showTags: e.target.checked })} />대본에 #태그 보이기 <small>#line: 등. 대사표에는 늘 들어감</small></label>
            <label title={dirtyYarn ? '저장하지 않은 대사 파일이 있어 지금은 붙이지 않습니다. 먼저 Ctrl+S' : undefined}>
              <input type="checkbox" checked={lineIds && !dirtyYarn} disabled={dirtyYarn || !formats.includes('xlsx')} onChange={(e) => setLineIds(e.target.checked)} />
              대사표 ID 고정 <small>{dirtyYarn ? '먼저 저장(Ctrl+S)해야 켤 수 있음' : 'ID 없는 줄에 #line: 을 붙여 원고에 저장. 줄을 옮기거나 고쳐도 ID 가 그대로라 검수 의견·번역이 같은 줄을 가리킴'}</small>
            </label>
          </fieldset>

          <fieldset>
            <legend>대본 모양</legend>
            <label><input type="checkbox" checked={opt.titlePage} onChange={(e) => setOpt({ ...opt, titlePage: e.target.checked })} />표지 <small>프로젝트 이름·날짜·분량·차례</small></label>
            <label className="ex-inline">쪽 나누기
              <select value={opt.pageBreak} onChange={(e) => setOpt({ ...opt, pageBreak: e.target.value as 'node' | 'file' | 'none' })}>
                <option value="file">파일마다</option>
                <option value="node">노드마다</option>
                <option value="none">나누지 않음</option>
              </select>
            </label>
          </fieldset>

          <fieldset>
            <legend>저장</legend>
            <label><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />내려받기와 함께 프로젝트 안에도 저장</label>
            {save && (
              <label className="ex-inline">폴더
                <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="내보내기" />
                <small>프로젝트 기준. 기본값은 story-studio.json 의 "내보내기". 같은 이름이 있으면 _2 를 붙여 새로 만듦</small>
              </label>
            )}
          </fieldset>

          {dirty > 0 && <p className="ex-note">저장하지 않은 편집 {dirty}개 파일도 반영합니다.</p>}
          {err && <p className="ex-error">{err}</p>}
          {results.length > 0 && (
            <ul className="ex-results">
              {results.map((r) => (
                <li key={r.format} className={r.error ? 'bad' : 'ok'}>
                  <b>{r.format}</b> {r.error ? r.error : <>{r.name} 내려받음{r.saved && <> · 프로젝트에 저장: <code>{r.saved}</code></>}{r.ids ? <> · 줄 ID {r.ids}개를 원고에 붙여 저장함</> : null}</>}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="ex-foot">
          <button className="ghost" onClick={preview} disabled={busy || scopeCount === 0} title="html 대본을 새 탭에서 열어 인쇄(PDF로 저장)">인쇄 미리보기</button>
          <span className="ex-spacer" />
          <button onClick={onClose}>닫기</button>
          <button className="primary" onClick={run} disabled={!canRun}><DownloadIcon />{busy ? '만드는 중…' : `내보내기 (${usable.length})`}</button>
        </div>
      </div>
    </div>
  );
}
