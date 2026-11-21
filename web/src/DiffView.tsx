// 판 비교: 노드마다 바뀐 줄과 앞뒤 두 줄.
import type React from 'react';
import type { DiffResult } from './api';
import type { LineOp } from '../../src/versions';

interface Props {
  diff: DiffResult;
  onOpen: (file: string, line: number) => void;
  /** 기준판이 아닌 판과 비교할 때 그 판 이름(예: 'AI 맡기기 전') */
  fromLabel?: string;
  /** 기준판이 아닌 판과 비교 중이면 기준판 비교로 돌아가는 단추 */
  onBaseline?: () => void;
}

const STATUS = { added: '새로 생김', removed: '없어짐', changed: '바뀜', moved: '파일 옮김' } as const;

export function DiffView({ diff, onOpen, fromLabel, onBaseline }: Props) {
  const items = [
    ...diff.nodes.map((n) => ({ key: 'n' + n.title, name: n.title, sub: n.oldFile ? `${n.oldFile} → ${n.file}` : n.file, file: n.file, status: n.status, ops: n.ops })),
    ...diff.otherFiles.map((f) => ({ key: 'f' + f.file, name: f.file, sub: '', file: f.file, status: f.status, ops: f.ops })),
  ];
  return (
    <div className="diff"><div className="diff-page">
      <div className="diff-head">
        {fromLabel && <span className="chip">{fromLabel}</span>}
        <span className="diff-ver">{diff.from}</span><span className="diff-arrow">→</span><span className="diff-ver">{diff.to}</span>
        <span className="grow" />
        <span className="diff-stat add">+{diff.added}줄</span><span className="diff-stat del">−{diff.removed}줄</span>
        <span className="muted small">노드 {items.length}곳</span>
        {onBaseline && <button className="small ghost" onClick={onBaseline} title="기준판(★) 대비 비교로 돌아갑니다">기준판과 비교</button>}
      </div>
      {items.length === 0 && <div className="diff-same">{onBaseline ? '그 판과' : '기준판과'} 지금 원고가 같습니다. 바뀐 곳이 없습니다.</div>}
      {items.map((it) => (
        <section key={it.key} className="diff-node">
          <h4><span className="diff-name">{it.name}</span> <span className={`chip st-${it.status}`}>{STATUS[it.status]}</span> <span className="muted small">{it.sub}</span></h4>
          <Ops ops={it.ops} onLine={(l) => onOpen(it.file, l)} />
        </section>
      ))}
    </div></div>
  );
}

function Ops({ ops, onLine }: { ops: LineOp[]; onLine: (l: number) => void }) {
  const show = new Array(ops.length).fill(false);
  ops.forEach((o, i) => { if (o.op !== 'same') for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < ops.length) show[k] = true; });
  const out: React.ReactElement[] = [];
  let gap = false;
  ops.forEach((o, i) => {
    if (!show[i]) { if (!gap) out.push(<div key={'g' + i} className="d-gap">⋯ 같은 줄 생략</div>); gap = true; return; }
    gap = false;
    out.push(
      <div key={i} className={`d-line d-${o.op}`} onClick={() => o.newLine && onLine(o.newLine)} title={o.newLine ? '쓰기 화면에서 이 줄 열기' : undefined}>
        <span className="d-no">{o.oldLine ?? ''}</span><span className="d-no">{o.newLine ?? ''}</span>
        <span className="d-sign">{o.op === 'add' ? '+' : o.op === 'del' ? '−' : ' '}</span>
        <span className="d-text">{o.text || ' '}</span>
      </div>,
    );
  });
  return <div className="d-ops">{out}</div>;
}
