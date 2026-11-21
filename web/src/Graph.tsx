// 흐름도: 노드와 <<jump>> 연결. 노드를 누르면 그 노드를 연다.
import { useMemo } from 'react';
import { ReactFlow, Background, Controls, MarkerType, type Edge, type Node } from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import type { ProjectData } from './api';

interface Props {
  data: ProjectData;
  onOpen: (file: string, line: number) => void;
}

const W = 210;
const H = 74;

export function Graph({ data, onOpen }: Props) {
  const { nodes, edges } = useMemo(() => {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 70 });
    g.setDefaultEdgeLabel(() => ({}));
    const known = new Set(data.nodes.map((n) => n.title));
    const missing = new Set(data.edges.filter((e) => !known.has(e.to)).map((e) => e.to));
    const diagBy = new Map<string, { error: number; warning: number }>();
    for (const d of data.diagnostics) if (d.node) {
      const c = diagBy.get(d.node) ?? { error: 0, warning: 0 };
      if (d.severity === 'error') c.error++; else if (d.severity === 'warning') c.warning++;
      diagBy.set(d.node, c);
    }
    const starts = new Set(data.config.시작노드 ?? []);
    for (const n of data.nodes) g.setNode(n.title, { width: W, height: H });
    for (const m of missing) g.setNode(m, { width: W, height: 44 });
    for (const e of data.edges) g.setEdge(e.from, e.to);
    dagre.layout(g);

    const rfNodes: Node[] = data.nodes.map((n) => {
      const p = g.node(n.title);
      const dc = diagBy.get(n.title);
      return {
        id: n.title,
        position: { x: p.x - W / 2, y: p.y - H / 2 },
        data: {
          label: (
            <div className="g-node">
              <b>{starts.has(n.title) ? '▶ ' : ''}{n.title}</b>
              <div className="muted">{n.file} · 대사 {n.lineCount}</div>
              <div className="g-who">{n.speakers.slice(0, 4).join(', ')}{n.speakers.length > 4 ? ' …' : ''}</div>
              {dc && (dc.error > 0 || dc.warning > 0) && <div className="g-diag">{dc.error ? `오류 ${dc.error} ` : ''}{dc.warning ? `경고 ${dc.warning}` : ''}</div>}
            </div>
          ),
          file: n.file, line: n.line,
        },
        style: { width: W, borderColor: dc?.error ? '#d33' : starts.has(n.title) ? '#1d4ed8' : '#bbb' },
      };
    });
    for (const m of missing) {
      const p = g.node(m);
      rfNodes.push({ id: m, position: { x: p.x - W / 2, y: p.y - 22 }, data: { label: <div className="g-node missing">없는 노드: {m}</div> }, style: { width: W, borderColor: '#d33', borderStyle: 'dashed' } });
    }
    const rfEdges: Edge[] = data.edges.map((e, i) => ({
      id: `${e.from}-${e.to}-${i}`,
      source: e.from, target: e.to,
      label: e.option ? `선택: ${short(e.option)}` : e.condition ? short(e.condition) : undefined,
      animated: e.detour,
      markerEnd: { type: MarkerType.ArrowClosed },
      style: missing.has(e.to) ? { stroke: '#d33' } : undefined,
    }));
    return { nodes: rfNodes, edges: rfEdges };
  }, [data]);

  if (!data.nodes.length) return <p className="muted pad">노드가 없습니다.</p>;
  return (
    <div className="graph">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        fitView
        nodesDraggable
        nodesConnectable={false}
        onNodeClick={(_e, n) => { const d = n.data as { file?: string; line?: number }; if (d.file) onOpen(d.file, d.line ?? 1); }}
        proOptions={{ hideAttribution: true }}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}

function short(s: string) {
  return s.length > 18 ? s.slice(0, 17) + '…' : s;
}
