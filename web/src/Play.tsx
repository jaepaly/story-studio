// 플레이(미리 돌려 보기): 저장하지 않은 원고 그대로 대사를 처음부터 돌려 본다.
// 선택지를 고르고, 게임변수 값을 넣어 보고, 줄을 누르면 쓰기 화면의 그 줄로 간다.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, q, type FileData, type ProjectData } from './api';
import { parseYarn } from '../../src/yarn/parse';
import type { YarnFile } from '../../src/yarn/ast';
import { Playthrough, Runner, displayValue, parseInputValue, type LogEntry, type RunnerOptions, type Value } from '../../src/yarn/runtime';
import { speakerColor } from './util';
import './play.css';

interface Props {
  root: string;
  data: ProjectData;
  /** 열어 둔 파일(저장 안 한 편집 포함) */
  buffers: Record<string, { content: string }>;
  /** 지금 쓰기 화면에 열린 파일 */
  current?: string;
  /** 플레이 탭이 보이는가. 안 보일 때는 원고를 다시 읽지 않는다(기록은 남긴다) */
  active: boolean;
  onOpen: (file: string, line: number) => void;
}

const newSeed = () => 1 + Math.floor(Math.random() * 99999);

export function Play({ root, data, buffers, current, active, onOpen }: Props) {
  // ---- 원고 모으기: 열린 파일은 편집 중인 글, 나머지는 서버에서 ----
  const [fetched, setFetched] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState('');
  const yarnPaths = useMemo(() => data.files.map((f) => f.path), [data]);
  useEffect(() => {
    if (!active) return;
    let stop = false;
    const need = yarnPaths.filter((p) => !buffers[p]);
    Promise.all(need.map((p) => api<FileData>('GET', `/api/file?${q({ root, path: p })}`).then((f) => [p, f.content] as const)))
      .then((pairs) => { if (!stop) { setFetched(Object.fromEntries(pairs)); setLoadError(''); } })
      .catch((e) => { if (!stop) setLoadError((e as Error).message); });
    return () => { stop = true; };
    // buffers 는 열린 파일 목록이 바뀔 때만 다시 받는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, root, data, yarnPaths.join('|'), Object.keys(buffers).join('|')]);

  const sourceKey = active ? yarnPaths.map((p) => p + '\u0000' + (buffers[p]?.content ?? fetched[p] ?? '')).join('\u0001') : '';
  const lastFiles = useRef<YarnFile[]>([]);
  const files = useMemo(() => {
    if (!active) return lastFiles.current;
    const out: YarnFile[] = [];
    for (const p of yarnPaths) {
      const text = buffers[p]?.content ?? fetched[p];
      if (text !== undefined) out.push(parseYarn(text, p));
    }
    lastFiles.current = out;
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);
  const ready = yarnPaths.every((p) => buffers[p] || fetched[p] !== undefined);

  const nodeTitles = useMemo(() => files.flatMap((f) => f.nodes.map((n) => n.title)), [files]);
  const defaultStart = useMemo(() => {
    const cfg = (data.config.시작노드 ?? []).find((t) => nodeTitles.includes(t));
    if (cfg) return cfg;
    const cur = files.find((f) => f.path === current)?.nodes[0]?.title;
    return cur ?? nodeTitles[0] ?? '';
  }, [data.config.시작노드, nodeTitles, files, current]);

  // ---- 설정 ----
  const [start, setStart] = useState('');
  const startNode = start && nodeTitles.includes(start) ? start : defaultStart;
  const [seed, setSeed] = useState(newSeed);
  const [stepLines, setStepLines] = useState(false);
  const gameVars = data.config.게임변수 ?? [];
  /** 게임변수 입력칸(글 그대로). 빈칸은 '값 안 넣음' */
  const [inputs, setInputs] = useState<Record<string, string>>({});

  const [pt, setPt] = useState<Playthrough>();
  const [, setTick] = useState(0);
  const bump = () => setTick((t) => t + 1);
  const [note, setNote] = useState('');

  const optsFor = (s = seed, from = startNode): RunnerOptions => {
    const declared = new Runner(files, { start: from }).declared;
    const vars: Record<string, Value> = {};
    for (const [k, raw] of Object.entries(inputs)) if (raw !== '') vars[k] = parseInputValue(raw, declared.get(k));
    return { start: from, seed: s, vars, commands: data.config.명령 };
  };

  const restart = (s = seed, from = startNode) => {
    const p = new Playthrough(files, optsFor(s, from));
    p.advance(stepLines);
    setPt(p); setNote('');
  };

  // 처음 보일 때 시작
  useEffect(() => {
    if (active && ready && !pt && files.length) restart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ready, files]);

  // 원고가 바뀌면 같은 선택으로 그 자리까지 다시 돌린다
  const prevFiles = useRef(files);
  useEffect(() => {
    if (prevFiles.current === files) return;
    prevFiles.current = files;
    if (!pt || !active) return;
    const p = Playthrough.replay(files, optsFor(), pt.choices(), pt.log.length);
    setPt(p);
    setNote('고친 원고로 같은 선택을 따라 다시 돌렸습니다.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  const advance = () => { if (!pt) return; pt.advance(stepLines); bump(); };
  const choose = (i: number) => { if (!pt) return; pt.choose(i); pt.advance(stepLines); bump(); };
  const undo = () => { if (!pt) return; setPt(pt.undo()); setNote(''); };

  const setInput = (name: string, raw: string) => {
    setInputs((m) => ({ ...m, [name]: raw }));
    if (pt && raw !== '') { pt.runner.setVar(name, parseInputValue(raw, pt.runner.declared.get(name))); bump(); }
  };

  // 기록이 늘면 맨 아래로
  const endRef = useRef<HTMLDivElement>(null);
  const logLen = pt?.log.length ?? 0;
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }); }, [logLen]);

  const last = pt?.last;
  const canNext = !!pt && !pt.awaitingChoice && !pt.ended;

  // 단축키: 숫자 = 선택지, Enter·Space = 다음/계속, Backspace = 한 줄 뒤로
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!pt) return;
      if (pt.awaitingChoice && last?.type === 'options' && /^[1-9]$/u.test(e.key)) {
        const o = last.options[Number(e.key) - 1];
        if (o?.available) { e.preventDefault(); choose(o.index); }
      } else if ((e.key === 'Enter' || e.key === ' ') && canNext) { e.preventDefault(); advance(); }
      else if (e.key === 'Backspace') { e.preventDefault(); undo(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  if (!active) return null;
  if (loadError) return <p className="pad play-error">원고를 불러오지 못했습니다: {loadError}</p>;
  if (!ready) return <p className="muted pad">원고를 불러오는 중…</p>;
  if (!nodeTitles.length) return <p className="muted pad">돌려 볼 노드가 없습니다.</p>;

  const vars = pt?.runner.variables() ?? {};
  const declared = pt?.runner.declared ?? new Map<string, Value>();
  const allVarNames = [...new Set([...gameVars, ...declared.keys(), ...Object.keys(vars)])].sort((a, b) => a.localeCompare(b, 'ko'));

  return (
    <div className="play">
      <div className="play-bar">
        <label>시작 노드{' '}
          <select value={startNode} onChange={(e) => { setStart(e.target.value); restart(seed, e.target.value); }}>
            {nodeTitles.map((t) => <option key={t} value={t}>{t}{(data.config.시작노드 ?? []).includes(t) ? ' ★' : ''}</option>)}
          </select>
        </label>
        <button onClick={() => restart()} title="같은 무작위 씨앗으로 처음부터">처음부터</button>
        <button onClick={undo} disabled={!logLen} title="같은 선택으로 처음부터 다시 돌려 한 칸 앞에서 멈춥니다 (Backspace)">한 줄 뒤로</button>
        <label className="play-check"><input type="checkbox" checked={stepLines} onChange={(e) => setStepLines(e.target.checked)} /> 한 줄씩</label>
        <span className="grow" />
        <span className="muted small" title="무작위 줄(=>)·random() 이 이 값으로 정해집니다. 같은 값이면 같은 결과">무작위 씨앗 {seed}</span>
        <button className="small" onClick={() => { const s = newSeed(); setSeed(s); restart(s); }}>다른 무작위로</button>
      </div>
      {note && <div className="play-note muted small">{note}</div>}

      <div className="play-body">
        <div className="play-log">
          {pt?.log.map((e, i) => <Entry key={i} e={e} isLast={i === logLen - 1} pt={pt} onOpen={onOpen}
            onContinue={advance} onChoose={choose} />)}
          {canNext && last?.type !== 'command' && (
            <div className="play-next"><button onClick={advance}>다음 ▸</button> <span className="muted small">Enter</span></div>
          )}
          <div ref={endRef} />
        </div>

        <aside className="play-vars">
          {gameVars.length > 0 && <>
            <h4>게임변수</h4>
            <p className="muted small">게임이 넣어 주는 값. 비우면 선언값을 씁니다. 글은 그대로, 숫자·true/false 는 그 값으로, "따옴표" 는 늘 글로 읽습니다.</p>
            {gameVars.map((v) => (
              <div key={v} className="play-var-input">
                <span className="play-var-name">{v}</span>
                <input value={inputs[v] ?? ''} placeholder={declared.has(v) ? `선언값 ${JSON.stringify(declared.get(v))}` : '값 없음'}
                  onChange={(e) => setInput(v, e.target.value)} />
              </div>
            ))}
            <p className="muted small">플레이 중에 바꾸면 바로 반영됩니다. 앞부분까지 다시 보려면 '처음부터'.</p>
          </>}
          <h4>지금 값</h4>
          {allVarNames.length === 0 && <p className="muted small">변수가 없습니다.</p>}
          <table className="play-var-table">
            <tbody>
              {allVarNames.map((v) => (
                <tr key={v}>
                  <td className="play-var-name">{v}</td>
                  <td>{v in vars ? <ValueView v={vars[v]!} /> : <span className="muted">(값 없음)</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pt?.runner.currentNode && <p className="muted small">지금 노드: {pt.runner.currentNode}</p>}
        </aside>
      </div>
    </div>
  );
}

function ValueView({ v }: { v: Value }) {
  if (typeof v === 'string') return <span className="play-val-str">{v === '' ? '""' : `"${v}"`}</span>;
  return <span className="play-val">{displayValue(v)}</span>;
}

function Entry({ e, isLast, pt, onOpen, onContinue, onChoose }: {
  e: LogEntry; isLast: boolean; pt: Playthrough; onOpen: (file: string, line: number) => void; onContinue: () => void; onChoose: (i: number) => void;
}) {
  const where = e.type !== 'end' && e.file ? `${e.file}:${e.line} · ${e.node}` : undefined;
  const go = () => { if (e.type !== 'end' && e.file) onOpen(e.file, e.line); };
  switch (e.type) {
    case 'line':
      return (
        <div className="play-line" onClick={go} title={where}>
          {e.speaker
            ? <><span className="play-who" style={{ color: speakerColor(e.speaker) }}>{e.speaker}</span><span className="play-say">{e.text}</span></>
            : <span className="play-say play-narration">{e.text}</span>}
        </div>
      );
    case 'command':
      return (
        <div className={`play-cmd ${e.known ? '' : 'unknown'}`}>
          <span onClick={go} title={where} className="play-cmd-text">⚙ {e.name} {e.args}</span>
          {!e.known && <span className="small"> · 설정 '명령' 에 없는 명령</span>}
          {isLast && !pt.ended && <button className="small" onClick={onContinue}>{e.known ? '계속' : '그래도 계속'}</button>}
        </div>
      );
    case 'options':
      return (
        <div className="play-options">
          {e.options.map((o, k) => {
            const picked = e.chosen === o.index;
            const waiting = e.chosen === undefined;
            return (
              <div key={o.index} className={`play-option ${picked ? 'picked' : ''} ${!waiting && !picked ? 'faded' : ''}`}>
                {waiting
                  ? <button disabled={!o.available} onClick={() => onChoose(o.index)}
                      title={o.available ? `${k + 1} 키로 고르기` : `조건이 맞지 않음: ${o.condition ?? ''}`}>
                      <span className="play-key">{k + 1}</span>
                      {o.speaker && <b style={{ color: speakerColor(o.speaker) }}>{o.speaker}: </b>}{o.text}
                    </button>
                  : <span className="play-option-done">{picked ? '▸ ' : ''}{o.speaker ? `${o.speaker}: ` : ''}{o.text}</span>}
                {!o.available && <span className="play-cond small">조건 안 맞음 <code>{o.condition}</code>{o.error ? ` · ${o.error}` : ''}</span>}
                <span className="play-src small" onClick={() => onOpen(o.file, o.line)} title={`${o.file}:${o.line}`}>↗</span>
              </div>
            );
          })}
        </div>
      );
    case 'error':
      return (
        <div className="play-error" onClick={go} title={where}>
          ⚠ {e.message}{e.fatal ? ' — 더 진행할 수 없습니다.' : ''}
          {where && <span className="small muted"> ({where})</span>}
        </div>
      );
    case 'end':
      return <div className="play-end">— 끝 —</div>;
  }
}
