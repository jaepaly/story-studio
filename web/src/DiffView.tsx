// 판 비교: 노드마다 바뀐 줄과 앞뒤 두 줄.
import type React from 'react';
import type { DiffResult } from './api';
import type { LineOp } from '../../src/versions';

interface Props {
  diff: DiffResult;
  onOpen: (file: string, line: number) => void;
}

const STATUS = { added: '새로 생김', removed: '없어짐', changed: '바뀜', moved: '파일 옮김' } as const;

export function DiffView({ diff, onOpen }: Props) {
  const items = [
    ...diff.nodes.map((n) => ({ key: 'n' + n.title, name: n.title, sub: n.oldFile ? `${n.oldFile} → ${n.file}` : n.file, file: n.file, status: n.status, ops: n.ops })),
    ...diff.otherFiles.map((f) => ({ key: 'f' + f.file, name: f.file, sub: '', file: f.file, status: f.status, ops: f.ops })),
  ];
  return (
    <div className="diff">
      <div className="diff-head">
        <b>{diff.from}</b> → <b>{diff.to}</b>
        <span className="add">+{diff.added}</span><span className="del">-{diff.removed}</span>
      </div>
      {items.length === 0 && <p className="muted">바뀐 곳이 없습니다.</p>}
      {items.map((it) => (
        <section key={it.key} className="diff-node">
          <h4>{it.name} <span className={`chip st-${it.status}`}>{STATUS[it.status]}</span> <span className="muted">{it.sub}</span></h4>
          <Ops ops={it.ops} onLine={(l) => onOpen(it.file, l)} />
        </section>
      ))}
    </div>
  );
}

function Ops({ ops, onLine }: { ops: LineOp[]; onLine: (l: number) => void }) {
  const show = new Array(ops.length).fill(false);
  ops.forEach((o, i) => { if (o.op !== 'same') for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < ops.length) show[k] = true; });
  const out: React.ReactElement[] = [];
  let gap = false;
  ops.forEach((o, i) => {
    if (!show[i]) { if (!gap) out.push(<div key={'g' + i} className="d-gap">⋯</div>); gap = true; return; }
    gap = false;
    out.push(
      <div key={i} className={`d-line d-${o.op}`} onClick={() => o.newLine && onLine(o.newLine)}>
        <span className="d-no">{o.oldLine ?? ''}</span><span className="d-no">{o.newLine ?? ''}</span>
        <span className="d-sign">{o.op === 'add' ? '+' : o.op === 'del' ? '-' : ' '}</span>
        <span className="d-text">{o.text || ' '}</span>
      </div>,
    );
  });
  return <div className="d-ops">{out}</div>;
}
