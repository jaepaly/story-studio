// 흐름도: 노드와 <<jump>> 연결. 노드를 누르면 그 노드를 연다.
import { memo, useMemo } from 'react';
import { ReactFlow, Background, BackgroundVariant, BaseEdge, Controls, EdgeLabelRenderer, MiniMap, Handle, Position, MarkerType, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import type { ProjectData } from './api';
import { speakerColor } from './util';
import { Icon } from './icons';
import type { Theme } from './prefs';

interface Props {
  data: ProjectData;
  theme: Theme;
  onOpen: (file: string, line: number) => void;
}

interface StoryData extends Record<string, unknown> {
  title: string; file: string; line: number; lineCount: number; speakers: string[];
  start: boolean; error: number; warning: number;
}
interface MissingData extends Record<string, unknown> { title: string }
type StoryNode = Node<StoryData, 'story'>;
type MissingNode = Node<MissingData, 'missing'>;

const W = 232;
const H = 104;

const StoryCard = memo(({ data }: NodeProps<StoryNode>) => {
  const state = data.error ? 'is-error' : data.warning ? 'is-warning' : '';
  return (
    <div className={`gn ${data.start ? 'is-start' : ''} ${state}`} title={`${data.title} — 눌러서 쓰기 화면으로`}>
      <Handle type="target" position={Position.Top} />
      <div className="gn-head">
        {data.start && <span className="gn-start"><Icon name="play" size={10} />시작</span>}
        <span className="gn-title">{data.title}</span>
      </div>
      <div className="gn-meta">{data.file.split('/').pop()} · 대사 {data.lineCount}</div>
      <div className="gn-who">
        {data.speakers.slice(0, 3).map((s) => <span key={s} className="gn-sp"><i style={{ background: speakerColor(s) }} />{s}</span>)}
        {data.speakers.length > 3 && <span className="gn-more">+{data.speakers.length - 3}</span>}
        {data.speakers.length === 0 && <span className="gn-more">화자 없음</span>}
      </div>
      {(data.error > 0 || data.warning > 0) && (
        <div className="gn-diag">
          {data.error > 0 && <span className="err">오류 {data.error}</span>}
          {data.warning > 0 && <span className="warn">경고 {data.warning}</span>}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
});

const MissingCard = memo(({ data }: NodeProps<MissingNode>) => (
  <div className="gn is-missing" title="이 이름의 노드가 없습니다. 오타이거나 아직 쓰지 않은 노드입니다.">
    <Handle type="target" position={Position.Top} />
    <div className="gn-meta">없는 노드</div>
    <div className="gn-title">{data.title}</div>
  </div>
));

const nodeTypes = { story: StoryCard, missing: MissingCard };

/** 자기 자신으로 돌아가는 연결: 카드 오른쪽으로 크게 돌아 들어온다 */
function LoopEdge({ sourceX, sourceY, targetX, targetY, markerEnd, style, label }: EdgeProps) {
  const out = W * 0.72;
  const path = `M ${sourceX} ${sourceY} C ${sourceX + out} ${sourceY + 70}, ${targetX + out} ${targetY - 70}, ${targetX} ${targetY}`;
  const lx = sourceX + out * 0.78;
  const ly = (sourceY + targetY) / 2;
  return (
    <>
      <BaseEdge path={path} markerEnd={markerEnd} style={style} />
      {label && (
        <EdgeLabelRenderer>
          <div className="loop-label" style={{ transform: `translate(0, -50%) translate(${lx}px, ${ly}px)` }}>{label}</div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const edgeTypes = { loop: LoopEdge };

export function Graph({ data, theme, onOpen }: Props) {
  const { nodes, edges } = useMemo(() => {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: 84 });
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
    for (const m of missing) g.setNode(m, { width: W, height: 60 });
    for (const e of data.edges) g.setEdge(e.from, e.to);
    dagre.layout(g);

    const rfNodes: (StoryNode | MissingNode)[] = data.nodes.map((n) => {
      const p = g.node(n.title);
      const dc = diagBy.get(n.title);
      return {
        id: n.title,
        type: 'story',
        position: { x: p.x - W / 2, y: p.y - H / 2 },
        style: { width: W },
        data: {
          title: n.title, file: n.file, line: n.line, lineCount: n.lineCount, speakers: n.speakers,
          start: starts.has(n.title), error: dc?.error ?? 0, warning: dc?.warning ?? 0,
        },
      };
    });
    for (const m of missing) {
      const p = g.node(m);
      rfNodes.push({ id: m, type: 'missing', position: { x: p.x - W / 2, y: p.y - 30 }, style: { width: W }, data: { title: m } });
    }
    const rfEdges: Edge[] = data.edges.map((e, i) => {
      const kind = missing.has(e.to) ? 'broken' : e.option ? 'option' : e.condition ? 'condition' : 'plain';
      return {
        id: `${e.from}-${e.to}-${i}`,
        source: e.from, target: e.to,
        type: e.from === e.to ? 'loop' : undefined,
        className: `edge-${kind}`,
        label: e.option ? `▸ ${short(e.option)}` : e.condition ? `? ${short(e.condition)}` : e.detour ? '다녀오기' : undefined,
        labelShowBg: true,
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 4,
        animated: e.detour,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: `var(--edge-${kind})` },
      };
    });
    return { nodes: rfNodes, edges: rfEdges };
  }, [data]);

  return (
    <div className="graph">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={theme}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
        minZoom={0.15}
        nodesDraggable
        nodesConnectable={false}
        onNodeClick={(_e, n) => { const d = n.data as Partial<StoryData>; if (d.file) onOpen(d.file, d.line ?? 1); }}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap pannable zoomable position="bottom-right"
          nodeBorderRadius={6}
          nodeColor={(n) => n.type === 'missing' ? 'var(--danger)' : (n.data as StoryData).error ? 'var(--danger)' : (n.data as StoryData).start ? 'var(--accent)' : 'var(--minimap-node)'} />
      </ReactFlow>
      <div className="graph-legend">
        <span><i className="lg lg-start" />시작 노드</span>
        <span><i className="lg lg-option" />선택지</span>
        <span><i className="lg lg-condition" />조건</span>
        <span><i className="lg lg-broken" />없는 노드로</span>
      </div>
    </div>
  );
}

function short(s: string) {
  return s.length > 20 ? s.slice(0, 19) + '…' : s;
}
