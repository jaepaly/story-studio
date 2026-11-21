// 흐름도: 노드와 <<jump>> 연결을 보고, 끌어서 고친다.
// - 노드를 끌어 놓으면 그 노드 머리글에 position: x,y 를 적는다(위치 없는 노드만 자동 배치).
// - 빈 곳 두 번 누르기: 새 노드 · 노드 아래 점을 끌어 다른 노드에 놓기: 잇기 · 선 고르고 Delete: 지우기
// - "순서 노드"(판 순서를 <<if $X == 값>> 사슬로 정하는 노드)가 있으면 판 순서를 한 줄로 보여 주고, 선을 끌어 순서를 바꾼다.
// 고친 내용은 열린 파일 버퍼에만 들어가고(쓰기 화면과 같이 '저장 안 됨'), Ctrl+S 로 저장한다. Ctrl+Z 는 흐름도에서 한 동작씩 되돌린다.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, BaseEdge, Controls, EdgeLabelRenderer, MiniMap, Handle, Position, MarkerType,
  useEdgesState, useNodesInitialized, useNodesState, useReactFlow,
  type Edge, type EdgeProps, type FinalConnectionState, type HandleType, type Node, type NodeProps, type OnConnectEnd,
} from '@xyflow/react';
import { api, q, type FileData, type ProjectData } from './api';
import { parseYarn } from '../../src/yarn/parse';
import type { YarnFile } from '../../src/yarn/ast';
import type { EdgeInfo, NodeSummary, SpokenLine } from '../../src/summary';
import {
  appendNode, collectFile, endJump, findOrders, insertLink, jumpPlace, nodePosition, orderAfter, orderEndAfter, removeLines, removeNode,
  rewriteOrder, setPositions, suggestTitle, type JumpPlace, type NewLink, type OrderInfo, type Point,
} from '../../src/yarn/structure';
import { checkNodeTitle } from '../../src/rename';
import { composing } from './assist/Picker';
import { dagreLayout, layout, SIZE, type BoxKind, type LayoutEdge, type LayoutNode } from './graph/layout';
import { speakerColor } from './util';
import { Icon } from './icons';
import { usePersistent, type Theme } from './prefs';
import './graph/graph.css';

export interface GraphEdit { before: string; after: string }

interface Props {
  root: string;
  /** 서버 요약(점검은 저장 안 한 편집 기준) */
  data: ProjectData;
  theme: Theme;
  /** 열린 파일(저장 안 한 편집 포함). content 는 줄바꿈을 \n 으로 맞춘 글 */
  buffers: Record<string, { content: string; saved: string }>;
  /** 쓰기 화면에 열린 파일(새 노드를 넣을 기본 파일) */
  current?: string;
  onOpen: (file: string, line: number) => void;
  /** 파일 글을 고친다. 열려 있지 않으면 불러와 버퍼에 올린 뒤 고친다. 저장은 하지 않는다 */
  onEdit: (path: string, change: (text: string) => string) => Promise<GraphEdit>;
}

interface StoryData extends Record<string, unknown> {
  title: string; file: string; line: number; lineCount: number; speakers: string[];
  start: boolean; error: number; warning: number;
  /** 판 순서로 볼 때: 몇째 판인지, 순서에 없는 판인지 */
  orderIndex?: number; orderOut?: boolean;
}
interface OrderData extends Record<string, unknown> { title: string; file: string; line: number; count: number; missing: number }
interface MissingData extends Record<string, unknown> { title: string }

type JumpEdge = { kind: 'jump'; from: string; to: string; file: string; line: number };
type OrderEdge = { kind: 'order'; order: string; after: string | null; before: string | null };
type EdgeData = JumpEdge | OrderEdge;

const W = SIZE.story.w;

// ---------------- 카드 ----------------

const SourceHandle = () => <Handle type="source" position={Position.Bottom} className="gh-source" aria-label="여기서 끌어 다른 노드에 놓으면 잇기" title="끌어서 다른 노드에 놓으면 잇습니다" />;
const TargetHandle = () => <Handle type="target" position={Position.Top} className="gh-target" aria-label="들어오는 선" />;

const StoryCard = memo(({ data }: NodeProps<Node<StoryData, 'story'>>) => {
  const state = data.error ? 'is-error' : data.warning ? 'is-warning' : '';
  return (
    <>
    <TargetHandle />
    <div className={`gn ${data.start ? 'is-start' : ''} ${state} ${data.orderOut ? 'is-out' : ''}`} title={`${data.title} — 두 번 누르면 쓰기 화면으로`}>
      <div className="gn-head">
        {data.start && <span className="gn-start"><Icon name="play" size={10} />시작</span>}
        {data.orderIndex !== undefined && <span className="gn-order" title={`판 순서 ${data.orderIndex}째`}>{data.orderIndex}</span>}
        <span className="gn-title">{data.title}</span>
        {data.orderOut && <span className="gn-out">순서에 없음</span>}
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
    </div>
    <SourceHandle />
    </>
  );
});

/** 판 순서로 볼 때 접어 둔 순서 노드 */
const OrderCard = memo(({ data }: NodeProps<Node<OrderData, 'order'>>) => (
  <>
    <TargetHandle />
    <div className="gn gn-order-node" title={`${data.title} — 판 순서를 정하는 노드. 두 번 누르면 쓰기 화면으로`}>
      <div className="gn-head"><Icon name="layers" size={13} /><span className="gn-title">{data.title}</span></div>
      <div className="gn-meta">판 순서 {data.count}개{data.missing ? ` · 빠진 판 ${data.missing}` : ''}</div>
    </div>
    <SourceHandle />
  </>
));

const MissingCard = memo(({ data }: NodeProps<Node<MissingData, 'missing'>>) => (
  <>
    <TargetHandle />
    <div className="gn is-missing" title="이 이름의 노드가 없습니다. 오타이거나 아직 쓰지 않은 노드입니다.">
      <div className="gn-meta">없는 노드</div>
      <div className="gn-title">{data.title}</div>
    </div>
  </>
));

const nodeTypes = { story: StoryCard, missing: MissingCard, order: OrderCard };

/** 자기 자신으로 돌아가는 연결: 카드 오른쪽으로 크게 돌아 들어온다 */
function LoopEdge({ sourceX, sourceY, targetX, targetY, markerEnd, style, label, interactionWidth }: EdgeProps) {
  const out = W * 0.72;
  const path = `M ${sourceX} ${sourceY} C ${sourceX + out} ${sourceY + 70}, ${targetX + out} ${targetY - 70}, ${targetX} ${targetY}`;
  const lx = sourceX + out * 0.78;
  const ly = (sourceY + targetY) / 2;
  return (
    <>
      <BaseEdge path={path} markerEnd={markerEnd} style={style} interactionWidth={interactionWidth} />
      {label && (
        <EdgeLabelRenderer>
          <div className="loop-label" style={{ transform: `translate(0, -50%) translate(${lx}px, ${ly}px)` }}>{label}</div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const edgeTypes = { loop: LoopEdge };

// ---------------- 되돌리기 기록 (프로젝트마다, 탭을 오가도 남는다) ----------------

interface Step { label: string; changes: { path: string; before: string; after: string }[] }
const HISTORY = new Map<string, Step[]>();
const historyOf = (root: string) => { if (!HISTORY.has(root)) HISTORY.set(root, []); return HISTORY.get(root)!; };

// ---------------- 화면 ----------------

export function Graph(props: Props) {
  return <ReactFlowProvider><GraphInner {...props} /></ReactFlowProvider>;
}

type Dialog =
  | { kind: 'newNode'; at: Point; file: string }
  | { kind: 'replace'; from: string; link: NewLink; existing: string }
  | { kind: 'delete'; edge: JumpEdge; place: JumpPlace }
  | { kind: 'deleteOrder'; order: string; stage: string }
  | { kind: 'arrange' }
  | { kind: 'deleteNode'; title: string };
interface ConnectMenu { x: number; y: number; from: string; to: string; step: 'menu' | 'option' }
interface Toast { text: string; error?: boolean; id: number }

function GraphInner({ root, data, theme, buffers, current, onOpen, onEdit }: Props) {
  const rf = useReactFlow();
  // 처음 열 때: 전체를 담으면 글자를 못 읽을 만큼 작아지면 시작 노드에 맞춰 읽을 수 있는 크기로
  const measured = useNodesInitialized();
  const firstFit = useRef(false);
  useEffect(() => {
    if (!measured || firstFit.current) return;
    firstFit.current = true;
    rf.fitView({ padding: 0.2, maxZoom: 1.1 }).then(() => {
      if (rf.getZoom() >= 0.55) return;
      const all = rf.getNodes();
      const start = all.find((n) => (n.data as Partial<StoryData>).start) ?? all.slice().sort((x, y) => x.position.y - y.position.y)[0];
      if (!start) return;
      const w = start.measured?.width ?? W;
      void rf.setCenter(start.position.x + w / 2, start.position.y + 260, { zoom: 0.85 });
    });
  }, [measured, rf]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;

  // ---- 원고 모으기: 열린 파일은 편집 중인 글, 나머지는 서버에서 ----
  const paths = useMemo(() => data.files.map((f) => f.path), [data]);
  const [fetched, setFetched] = useState<Record<string, string>>();
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    let stop = false;
    const need = paths.filter((p) => !buffersRef.current[p]);
    Promise.all(need.map((p) => api<FileData>('GET', `/api/file?${q({ root, path: p })}`).then((f) => [p, f.content.replace(/\r\n?/gu, '\n')] as const)))
      .then((pairs) => { if (!stop) { setFetched(Object.fromEntries(pairs)); setLoadError(''); } })
      .catch((e) => { if (!stop) setLoadError((e as Error).message); });
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, data, Object.keys(buffers).join('|')]);
  const ready = fetched !== undefined && paths.every((p) => buffers[p] || fetched[p] !== undefined);
  const sourceKey = ready ? paths.map((p) => p + '\u0000' + (buffers[p]?.content ?? fetched![p])).join('\u0001') : '';
  const files = useMemo<YarnFile[]>(() => {
    if (!ready) return [];
    return paths.map((p) => parseYarn(buffers[p]?.content ?? fetched![p]!, p));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  // ---- 모형: 노드·연결·순서 노드 ----
  const model = useMemo(() => {
    const nodes: NodeSummary[] = [];
    const edges: EdgeInfo[] = [];
    const lines: SpokenLine[] = [];
    for (const f of files) collectFile(f, nodes, edges, lines);
    const byTitle = new Map<string, NodeSummary>();
    for (const n of nodes) if (!byTitle.has(n.title)) byTitle.set(n.title, n);
    const orders = findOrders(files);
    const fileByPath = new Map(files.map((f) => [f.path, f]));
    return { nodes, edges, byTitle, orders, fileByPath };
  }, [files]);

  const [view, setView] = usePersistent<'order' | 'real'>('ss.graphView', 'order');
  const orderView = view === 'order' && model.orders.length > 0;
  const orderBy = useMemo(() => new Map(model.orders.map((o) => [o.node, o])), [model.orders]);
  /** 노드 → 그 노드가 든 판(첫 노드 제목) */
  const stageOfNode = useMemo(() => {
    const m = new Map<string, { order: OrderInfo; stage: string }>();
    for (const o of model.orders) for (const s of o.stages) for (const t of s.members) if (!m.has(t)) m.set(t, { order: o, stage: s.title });
    return m;
  }, [model.orders]);

  // ---- 화면에 그릴 노드·선 ----
  const display = useMemo(() => {
    const diagBy = new Map<string, { error: number; warning: number }>();
    for (const d of data.diagnostics) if (d.node) {
      const c = diagBy.get(d.node) ?? { error: 0, warning: 0 };
      if (d.severity === 'error') c.error++; else if (d.severity === 'warning') c.warning++;
      diagBy.set(d.node, c);
    }
    const starts = new Set(data.config.시작노드 ?? []);
    const stageMark = new Map<string, { orderIndex?: number; orderOut?: boolean }>();
    if (orderView) for (const o of model.orders) {
      o.sequence.forEach((t, i) => stageMark.set(t, { orderIndex: i + 1 }));
      for (const t of o.missing) stageMark.set(t, { orderOut: true });
    }

    const lnodes: LayoutNode[] = [];
    const ledges: LayoutEdge[] = [];
    const rfNodes: Node[] = [];
    for (const n of model.byTitle.values()) {
      const o = orderView ? orderBy.get(n.title) : undefined;
      const kind: BoxKind = o ? 'order' : 'story';
      lnodes.push({ id: n.title, kind, fixed: nodePosition(n) });
      const dc = diagBy.get(n.title);
      rfNodes.push({
        id: n.title, type: kind, position: { x: 0, y: 0 }, style: { width: SIZE[kind].w },
        data: o
          ? { title: n.title, file: n.file, line: n.line, count: o.sequence.length, missing: o.missing.length } satisfies OrderData
          : {
              title: n.title, file: n.file, line: n.line, lineCount: n.lineCount, speakers: n.speakers,
              start: starts.has(n.title), error: dc?.error ?? 0, warning: dc?.warning ?? 0, ...stageMark.get(n.title),
            } satisfies StoryData,
      });
    }

    const hidden = (e: EdgeInfo) => orderView && model.orders.some((o) =>
      (e.from === o.node && e.line >= o.ifLine && e.line <= o.endifLine)
      || (e.to === o.node && o.stages.some((s) => s.returners.includes(e.from))));
    const shown = model.edges.filter((e) => !hidden(e));
    const missing = new Set(shown.filter((e) => !model.byTitle.has(e.to)).map((e) => e.to));
    for (const m of missing) {
      lnodes.push({ id: m, kind: 'missing' });
      rfNodes.push({ id: m, type: 'missing', position: { x: 0, y: 0 }, style: { width: W }, data: { title: m } satisfies MissingData });
    }

    const rfEdges: Edge[] = shown.map((e) => {
      const kind = missing.has(e.to) ? 'broken' : e.option ? 'option' : e.condition ? 'condition' : 'plain';
      const file = model.byTitle.get(e.from)?.file ?? '';
      ledges.push({ from: e.from, to: e.to });
      return {
        id: `j|${file}|${e.line}|${e.from}|${e.to}`,
        source: e.from, target: e.to,
        type: e.from === e.to ? 'loop' : undefined,
        className: `edge-${kind}`,
        label: e.option ? `▸ ${short(e.option)}` : e.condition ? `? ${short(e.condition)}` : e.detour ? '다녀오기' : undefined,
        labelShowBg: true,
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 4,
        animated: e.detour,
        interactionWidth: 16,
        reconnectable: false,
        ariaLabel: `${e.from} 에서 ${e.to} 로 가는 선${e.option ? ` (선택지 ${e.option})` : e.condition ? ' (조건 안)' : ''}`,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: `var(--edge-${kind})` },
        data: { kind: 'jump', from: e.from, to: e.to, file, line: e.line } satisfies JumpEdge,
      };
    });

    // 판 순서 선: 순서 노드 → 첫 판 → (그 판의 돌아오는 노드) → 다음 판 → … → 끝
    if (orderView) for (const o of model.orders) {
      const back = (t: string) => o.stages.find((s) => s.title === t)?.returners[0] ?? t;
      let from = o.node;
      let after: string | null = null;
      const push = (to: string, before: string | null) => {
        ledges.push({ from, to });
        rfEdges.push({
          id: `o|${o.node}|${after ?? '^'}`,
          source: from, target: to,
          className: 'edge-order',
          label: after === null ? '처음' : undefined,
          labelShowBg: true, labelBgPadding: [6, 3] as [number, number], labelBgBorderRadius: 4,
          interactionWidth: 26,
          reconnectable: true,
          zIndex: 1,
          ariaLabel: `판 순서: ${after ?? '처음'} 다음 ${before ?? `끝(${to})`}. 선 끝을 끌어 다른 판에 놓으면 순서가 바뀝니다`,
          markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: 'var(--edge-order)' },
          data: { kind: 'order', order: o.node, after, before } satisfies OrderEdge,
        });
      };
      for (const t of o.sequence) { if (!model.byTitle.has(t)) continue; push(t, t); from = back(t); after = t; }
      if (o.end && model.byTitle.has(o.end)) push(o.end, null);
    }
    return { rfNodes, rfEdges, lnodes, ledges };
  }, [model, orderView, orderBy, data.diagnostics, data.config.시작노드]);

  // ---- 배치 ----
  const prevRef = useRef(new Map<string, Map<string, Point>>());
  const viewKey = orderView ? 'order' : 'real';
  const positions = useMemo(() => {
    const prev = prevRef.current.get(viewKey) ?? new Map<string, Point>();
    const p = layout(display.lnodes, display.ledges, prev);
    const keep = new Map<string, Point>();
    for (const n of display.lnodes) if (!n.fixed) keep.set(n.id, p.get(n.id)!);
    prevRef.current.set(viewKey, keep);
    return p;
  }, [display, viewKey]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  /** 다음 그리기에서 고를 노드(새로 만든 노드) */
  const selectNext = useRef<string | undefined>(undefined);
  useEffect(() => {
    setNodes((prev) => {
      const sel = new Set(prev.filter((n) => n.selected).map((n) => n.id));
      if (selectNext.current && display.rfNodes.some((n) => n.id === selectNext.current)) { sel.clear(); sel.add(selectNext.current); selectNext.current = undefined; }
      return display.rfNodes.map((n) => ({ ...n, position: positions.get(n.id) ?? { x: 0, y: 0 }, selected: sel.has(n.id) }));
    });
    setEdges((prev) => {
      const sel = new Set(prev.filter((e) => e.selected).map((e) => e.id));
      return display.rfEdges.map((e) => ({ ...e, selected: sel.has(e.id) }));
    });
  }, [display, positions, setNodes, setEdges]);

  // ---- 알림 ----
  const [toast, setToast] = useState<Toast>();
  const say = useCallback((text: string, error = false) => setToast({ text, error, id: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast((c) => (c?.id === toast.id ? undefined : c)), toast.error ? 7000 : 3600);
    return () => clearTimeout(t);
  }, [toast]);

  // ---- 고치기와 되돌리기 ----
  const [histN, setHistN] = useState(() => historyOf(root).length);
  const run = useCallback(async (label: string, changes: { path: string; change: (t: string) => string }[]) => {
    const done: Step['changes'] = [];
    try {
      for (const c of changes) {
        const r = await onEdit(c.path, c.change);
        if (r.before !== r.after) done.push({ path: c.path, ...r });
      }
      if (done.length) say(`${label} · 저장은 Ctrl+S, 되돌리기는 Ctrl+Z`);
      return true;
    } catch (e) {
      say((e as Error).message, true);
      return false;
    } finally {
      if (done.length) {
        const h = historyOf(root);
        h.push({ label, changes: done });
        if (h.length > 100) h.shift();
        setHistN(h.length);
      }
    }
  }, [onEdit, root, say]);

  const undo = useCallback(async () => {
    const h = historyOf(root);
    const step = h.pop();
    setHistN(h.length);
    if (!step) { say('흐름도에서 되돌릴 것이 없습니다.'); return; }
    const stale = step.changes.filter((c) => buffersRef.current[c.path]?.content !== c.after);
    if (stale.length) {
      say(`'${step.label}' 뒤에 ${stale.map((c) => c.path.split('/').pop()).join(', ')} 가 쓰기 화면에서 바뀌어 되돌리지 않았습니다. 쓰기 화면에서 고쳐 주세요.`, true);
      return;
    }
    try {
      for (const c of [...step.changes].reverse()) await onEdit(c.path, () => c.before);
      say(`되돌림: ${step.label}`);
    } catch (e) { say((e as Error).message, true); }
  }, [onEdit, root, say]);

  // ---- 위치 저장 ----
  const savePositions = useCallback((moved: Node[]) => {
    const byFile = new Map<string, Record<string, Point>>();
    for (const n of moved) {
      const d = n.data as Partial<StoryData>;
      if (n.type === 'missing' || !d.file) {
        prevRef.current.get(viewKey)?.set(n.id, n.position); // 없는 노드는 적을 곳이 없으니 화면에서만 옮긴다
        continue;
      }
      if (!byFile.has(d.file)) byFile.set(d.file, {});
      byFile.get(d.file)![n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    }
    if (!byFile.size) return;
    const label = moved.length === 1 ? `${moved[0]!.id} 위치 옮기기` : `노드 ${moved.length}개 위치 옮기기`;
    run(label, [...byFile].map(([path, pos]) => ({ path, change: (t: string) => setPositions(t, pos) })));
  }, [run, viewKey]);

  // ---- 대화 상자 ----
  const [dialog, setDialog] = useState<Dialog>();
  const [menu, setMenu] = useState<ConnectMenu>();
  const titles = useMemo(() => [...model.byTitle.keys()], [model.byTitle]);

  const nearestFile = (at: Point) => {
    let best: { d: number; file: string } | undefined;
    for (const n of model.byTitle.values()) {
      const p = positions.get(n.title);
      if (!p) continue;
      const d = Math.hypot(p.x + W / 2 - at.x, p.y + SIZE.story.h / 2 - at.y);
      if (!best || d < best.d) best = { d, file: n.file };
    }
    return best?.file ?? (current && paths.includes(current) ? current : paths[0]);
  };

  const onPaneDouble = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (!el.closest('.react-flow__pane') || el.closest('.react-flow__node, .react-flow__edge, .react-flow__panel')) return;
    if (!paths.length) { say('먼저 왼쪽 목록에서 대사 파일을 만들어 주세요.', true); return; }
    const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    setDialog({ kind: 'newNode', at, file: nearestFile(at)! });
  };

  const createNode = async (title: string, file: string, at: Point) => {
    const pos = { x: Math.round(at.x - W / 2), y: Math.round(at.y - SIZE.story.h / 2) };
    const ok = await run(`새 노드 ${title}`, [{ path: file, change: (t) => appendNode(t, title, pos).text }]);
    if (ok) {
      setDialog(undefined);
      selectNext.current = title;
    }
  };

  // 선 잇기
  const linkTo = async (from: string, link: NewLink, replaceEnd = false) => {
    const n = model.byTitle.get(from);
    if (!n) return;
    const yn = model.fileByPath.get(n.file)?.nodes.find((x) => x.title === from);
    const end = yn && endJump(yn);
    if (end && !replaceEnd) { setMenu(undefined); setDialog({ kind: 'replace', from, link, existing: end.target ?? '다른 노드' }); return; }
    const label = link.kind === 'jump' ? `선 잇기 ${from} → ${link.to}` : `선택지 잇기 ${from} → ${link.to}`;
    if (await run(label, [{ path: n.file, change: (t) => insertLink(t, from, link, { replaceEnd }).text }])) { setMenu(undefined); setDialog(undefined); }
  };

  // 판 순서 바꾸기
  const applyOrder = async (o: OrderInfo, sequence: string[], end: string | undefined, label: string) => {
    if (sequence.join('|') === o.sequence.join('|') && end === o.end) return true;
    return run(label, [{ path: o.file, change: (t) => rewriteOrder(t, o, sequence, end) }]);
  };
  /** 순서 안에서 "a 다음은 c" (c 가 판이 아니면 a 를 마지막 판으로 하고 c 를 끝으로) */
  const orderLink = (o: OrderInfo, a: string | null, c: string) => {
    if (c === o.node) { say('순서 노드로 잇는 선은 판 순서에서 쓰지 않습니다.', true); return; }
    const cs = stageOfNode.get(c);
    if (cs && cs.order.node === o.node) {
      return applyOrder(o, orderAfter(o.sequence, a, cs.stage), o.end, `판 순서: ${a ?? '처음'} 다음 ${cs.stage}`);
    }
    return applyOrder(o, orderEndAfter(o.sequence, a), c, `판 순서: ${a ?? '처음'} 다음 끝(${c})`);
  };
  /** 연결의 출발 노드가 어느 순서의 어느 판인지(순서 노드 자신이면 '처음') */
  const orderFrom = (from: string): { o: OrderInfo; a: string | null } | undefined => {
    if (!orderView) return undefined;
    const o = orderBy.get(from);
    if (o) return { o, a: null };
    const s = stageOfNode.get(from);
    return s ? { o: s.order, a: s.stage } : undefined;
  };

  const reconnecting = useRef(false);
  const nodeAt = (event: MouseEvent | TouchEvent, st: FinalConnectionState) => {
    if (st.toNode) return st.toNode.id;
    const pt = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (!pt) return undefined;
    return document.elementFromPoint(pt.clientX, pt.clientY)?.closest('.react-flow__node')?.getAttribute('data-id') ?? undefined;
  };
  const onConnectEnd: OnConnectEnd = (event, st) => {
    if (reconnecting.current) return;
    let from = st.fromNode?.id;
    let to = nodeAt(event, st);
    if (!from || !to) return;
    if (st.fromHandle?.type === 'target') [from, to] = [to, from];
    if (!model.byTitle.has(from)) { say('없는 노드에서는 선을 낼 수 없습니다.', true); return; }
    const pt = 'changedTouches' in event ? event.changedTouches[0]! : event;
    const box = wrapRef.current!.getBoundingClientRect();
    setMenu({ x: Math.min(pt.clientX - box.left, box.width - 280), y: Math.min(pt.clientY - box.top, box.height - 200), from, to, step: 'menu' });
  };
  const onReconnectEnd = (event: MouseEvent | TouchEvent, edge: Edge, fixed: HandleType, st: FinalConnectionState) => {
    setTimeout(() => { reconnecting.current = false; }, 0);
    const d = edge.data as EdgeData | undefined;
    if (d?.kind !== 'order') return;
    const o = orderBy.get(d.order);
    const at = nodeAt(event, st);
    if (!o || !at) return;
    if (fixed === 'source') { // 선 끝(화살표)을 옮겼다: "after 다음은 at"
      if (at === edge.target) return;
      orderLink(o, d.after, at);
    } else { // 선 머리를 옮겼다: "at 다음은 before"
      if (at === edge.source) return;
      const a = at === o.node ? null : stageOfNode.get(at)?.order.node === o.node ? stageOfNode.get(at)!.stage : undefined;
      if (a === undefined) { say(`${at} 는 이 순서의 판이 아닙니다. 판이나 순서 노드에 놓아 주세요.`, true); return; }
      if (d.before === null) applyOrder(o, orderEndAfter(o.sequence, a), o.end, `판 순서: ${a ?? '처음'} 이 마지막 판`);
      else applyOrder(o, orderAfter(o.sequence, a, d.before), o.end, `판 순서: ${a ?? '처음'} 다음 ${d.before}`);
    }
  };

  // 선 지우기
  const askDelete = (edge: Edge) => {
    const d = edge.data as EdgeData | undefined;
    if (!d) return;
    if (d.kind === 'order') {
      if (d.before === null) { say('끝으로 가는 선은 지울 수 없습니다. 선 끝을 다른 노드로 끌어 바꾸세요.', true); return; }
      setDialog({ kind: 'deleteOrder', order: d.order, stage: d.before });
      return;
    }
    const text = buffersRef.current[d.file]?.content ?? fetched?.[d.file];
    const place = text !== undefined ? jumpPlace(text, d.from, d.line) : undefined;
    if (!place) { say('이 선의 줄을 찾지 못했습니다. 쓰기 화면에서 확인해 주세요.', true); return; }
    setDialog({ kind: 'delete', edge: d, place });
  };
  const doDelete = async (edge: JumpEdge, from: number, to: number, label: string) => {
    if (await run(label, [{ path: edge.file, change: (t) => removeLines(t, from, to) }])) setDialog(undefined);
  };

  // 자동 정리
  const arrange = async () => {
    const auto = dagreLayout(display.lnodes, display.ledges);
    const byFile = new Map<string, Record<string, Point>>();
    for (const n of model.byTitle.values()) {
      const p = auto.get(n.title);
      if (!p) continue;
      if (!byFile.has(n.file)) byFile.set(n.file, {});
      byFile.get(n.file)![n.title] = p;
    }
    prevRef.current.set(viewKey, new Map());
    if (await run('자동 정리', [...byFile].map(([path, pos]) => ({ path, change: (t: string) => setPositions(t, pos) })))) {
      setDialog(undefined);
      requestAnimationFrame(() => rf.fitView({ padding: 0.2, maxZoom: 1.1, duration: 300 }));
    }
  };

  // ---- 키보드: Ctrl+Z 되돌리기, Delete 선 지우기, Esc 닫기 ----
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (dialog) return; // 상자 안에서 처리
    const el = e.target as HTMLElement | null;
    if (el && (el.closest('input, textarea, select, [contenteditable="true"]'))) return;
    if (e.key === 'Escape') { if (menu) setMenu(undefined); else rf.setNodes((ns) => ns.map((n) => ({ ...n, selected: false }))); return; }
    if (menu) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const sel = edges.find((x) => x.selected);
      if (sel) { e.preventDefault(); askDelete(sel); return; }
      const node = rf.getNodes().find((x) => x.selected && model.byTitle.has(x.id));
      if (node) { e.preventDefault(); setDialog({ kind: 'deleteNode', title: node.id }); }
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  if (loadError) return <div className="graph graph-state"><div className="banner error"><Icon name="error" />원고를 읽지 못했습니다: {loadError}</div></div>;
  if (!ready) return <div className="graph graph-state"><span className="spinner" />흐름도를 그리는 중…</div>;

  const menuOrder = menu ? orderFrom(menu.from) : undefined;
  const orderItem = (() => {
    if (!menu || !menuOrder) return undefined;
    const { o, a } = menuOrder;
    if (menu.to === o.node) return undefined;
    const cs = stageOfNode.get(menu.to);
    if (cs && cs.order.node === o.node) return { label: <>판 순서: <b>{a ?? '처음'}</b> 다음에 <b>{cs.stage}</b></>, go: () => orderLink(o, a, menu.to) };
    return { label: <>판 순서: <b>{a ?? '처음'}</b> 다음에 끝(<b>{menu.to}</b>)</>, go: () => orderLink(o, a, menu.to) };
  })();

  return (
    <div className={`graph editable ${orderView ? 'order-view' : ''}`} ref={wrapRef}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={theme}
        minZoom={0.15}
        nodesDraggable
        nodesConnectable
        edgesReconnectable={false}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        onDoubleClick={onPaneDouble}
        onNodeDragStop={(_e, _n, moved) => savePositions(moved)}
        onNodeDoubleClick={(_e, n) => { const d = n.data as Partial<StoryData>; if (d.file) onOpen(d.file, d.line ?? 1); }}
        onEdgeDoubleClick={(_e, ed) => { const d = ed.data as EdgeData | undefined; if (d?.kind === 'jump') onOpen(d.file, d.line); }}
        onConnectEnd={onConnectEnd}
        onReconnect={() => { /* 손잡이를 그리려면 있어야 한다. 실제 처리는 onReconnectEnd (노드 몸통에 놓아도 되게) */ }}
        onReconnectStart={() => { reconnecting.current = true; }}
        onReconnectEnd={onReconnectEnd}
        onPaneClick={() => setMenu(undefined)}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
        <Controls showInteractive={false} position="bottom-left" />
        <MiniMap pannable zoomable position="bottom-right"
          nodeBorderRadius={6}
          nodeColor={(n) => n.type === 'missing' ? 'var(--danger)' : n.type === 'order' ? 'var(--edge-order)' : (n.data as StoryData).error ? 'var(--danger)' : (n.data as StoryData).start ? 'var(--accent)' : 'var(--minimap-node)'} />
      </ReactFlow>

      <div className="graph-legend">
        <span><i className="lg lg-start" />시작 노드</span>
        {orderView && <span><i className="lg lg-order" />판 순서</span>}
        <span><i className="lg lg-option" />선택지</span>
        <span><i className="lg lg-condition" />조건</span>
        <span><i className="lg lg-broken" />없는 노드로</span>
      </div>

      <div className="graph-tools">
        {model.orders.length > 0 && (
          <div className="seg sm graph-view" role="radiogroup" aria-label="흐름도 보기">
            <button role="radio" aria-checked={view === 'order'} className={view === 'order' ? 'on' : ''} onClick={() => setView('order')}
              title="판 순서를 한 줄로 잇고, 순서 노드는 작게 접어 둡니다">판 순서로 보기</button>
            <button role="radio" aria-checked={view === 'real'} className={view === 'real' ? 'on' : ''} onClick={() => setView('real')}
              title="파일에 적힌 <<jump>> 를 모두 그대로 보여 줍니다">실제 연결 보기</button>
          </div>
        )}
        <button className="small" onClick={() => setDialog({ kind: 'arrange' })} disabled={!model.nodes.length} title="모든 노드를 자동 배치로 다시 놓고 위치를 적습니다">
          <Icon name="refresh" size={13} />자동 정리
        </button>
        <button className="small" onClick={undo} disabled={histN === 0} title="흐름도에서 한 동작 되돌리기 (Ctrl+Z)" aria-label="되돌리기">
          <Icon name="undo" size={13} />되돌리기{histN > 0 && <span className="seg-count">{histN}</span>}
        </button>
      </div>

      {orderView && model.orders.map((o) => (
        <OrderPanel key={o.node} o={o}
          onChange={(seq, label) => applyOrder(o, seq, o.end, label)}
          onOpen={() => { const n = model.byTitle.get(o.node); if (n) onOpen(n.file, o.ifLine); }}
          onFocus={(t) => { const p = positions.get(t); if (p) rf.setCenter(p.x + W / 2, p.y + SIZE.story.h / 2, { zoom: Math.max(rf.getZoom(), 0.8), duration: 300 }); }} />
      ))}

      {model.nodes.length === 0 && (
        <div className="graph-empty">
          <div className="empty-icon"><Icon name="graph" size={26} /></div>
          <b>아직 노드가 없습니다</b>
          <span>빈 곳을 두 번 누르면 첫 노드를 만듭니다.</span>
        </div>
      )}

      <div className="graph-hint" aria-hidden="true">
        빈 곳 두 번 누르기: 새 노드 · 노드 아래 점을 끌어 놓기: 잇기 · 선·노드 고르고 <kbd>Delete</kbd>: 지우기 · <kbd>Ctrl+Z</kbd>: 되돌리기 · 노드 두 번 누르기: 쓰기 화면
      </div>

      {menu && (
        <ConnectMenuView menu={menu} orderItem={orderItem}
          onJump={() => linkTo(menu.from, { kind: 'jump', to: menu.to })}
          onOption={(text) => linkTo(menu.from, { kind: 'option', to: menu.to, text })}
          onStep={(step) => setMenu({ ...menu, step })}
          onClose={() => setMenu(undefined)} />
      )}

      {toast && (
        <div className={`graph-toast ${toast.error ? 'error' : ''}`} key={toast.id} role={toast.error ? 'alert' : 'status'}>
          <Icon name={toast.error ? 'alert' : 'check'} size={14} /><span>{toast.text}</span>
          <button className="icon-btn tiny" onClick={() => setToast(undefined)} aria-label="알림 닫기"><Icon name="x" size={12} /></button>
        </div>
      )}

      {dialog?.kind === 'newNode' && (
        <NewNodeDialog files={paths} file={dialog.file} titles={titles}
          onCreate={(t, f) => createNode(t, f, dialog.at)} onClose={() => setDialog(undefined)} />
      )}
      {dialog?.kind === 'replace' && (
        <GDialog title="이미 넘어가는 곳이 있습니다" onClose={() => setDialog(undefined)}
          actions={[{ label: '바꾸기', primary: true, run: () => linkTo(dialog.from, dialog.link, true) }]}>
          <p>이 노드(<b>{dialog.from}</b>)는 이미 끝에서 <b>{dialog.existing}</b> 로 넘어갑니다. 바꿀까요?</p>
          <p className="muted">바꾸면 끝의 <code>{`<<jump ${dialog.existing}>>`}</code> 줄 자리에 {dialog.link.kind === 'jump'
            ? <code>{`<<jump ${dialog.link.to}>>`}</code>
            : <>선택지 「{dialog.link.text.trim() || '…'}」</>} 이 들어갑니다.</p>
        </GDialog>
      )}
      {dialog?.kind === 'delete' && <DeleteDialog edge={dialog.edge} place={dialog.place}
        onDelete={(from, to, label) => doDelete(dialog.edge, from, to, label)}
        onOpen={() => { setDialog(undefined); onOpen(dialog.edge.file, dialog.place.line); }}
        onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'deleteOrder' && (() => {
        const o = orderBy.get(dialog.order);
        if (!o) return null;
        return (
          <GDialog title="판을 순서에서 뺄까요?" onClose={() => setDialog(undefined)}
            actions={[{ label: '순서에서 빼기', danger: true, run: async () => { if (await applyOrder(o, o.sequence.filter((t) => t !== dialog.stage), o.end, `판 순서에서 ${dialog.stage} 빼기`)) setDialog(undefined); } }]}>
            <p><b>{dialog.stage}</b> 를 판 순서에서 뺍니다. 앞 판이 그다음 판으로 바로 넘어갑니다.</p>
            <p className="muted">{o.node} 노드의 <code>{'<<if>>'}</code> 사슬만 고칩니다. 판 파일과 끝의 <code>{`<<set ${o.variable} = …>>`}</code> 은 그대로 둡니다. 다시 넣으려면 오른쪽 '판 순서' 에서 넣기를 누르세요.</p>
          </GDialog>
        );
      })()}
      {dialog?.kind === 'deleteNode' && (() => {
        const t = dialog.title;
        const s = model.byTitle.get(t);
        const yn = s ? model.fileByPath.get(s.file)?.nodes.find((x) => x.title === t) : undefined;
        const refs = model.edges.filter((e) => e.to === t && e.from !== t);
        const del = async () => {
          if (!s || !yn) return;
          if (await run(`노드 ${t} 지움`, [{ path: s.file, change: (text) => {
            const cur = parseYarn(text, s.file).nodes.find((x) => x.title === t);
            return cur ? removeNode(text, cur) : text;
          } }])) setDialog(undefined);
        };
        return (
          <GDialog title={`${t} 노드를 지울까요?`} onClose={() => setDialog(undefined)}
            actions={[{ label: '지우기', danger: true, run: del }]}>
            <p>노드 안의 줄 {yn ? yn.endLine - yn.line + 1 : 0}줄이 함께 지워집니다. Ctrl+Z 로 되돌릴 수 있습니다.</p>
            {refs.length > 0 && <p className="muted">이 노드로 넘어오는 곳이 {refs.length}곳 있습니다({[...new Set(refs.map((r) => r.from))].slice(0, 5).join(', ')}). 지우면 그 줄은 '없는 노드' 오류가 됩니다.</p>}
          </GDialog>
        );
      })()}
      {dialog?.kind === 'arrange' && (() => {
        const fileCount = new Set([...model.byTitle.values()].map((n) => n.file)).size;
        return (
          <GDialog title="자동 정리할까요?" onClose={() => setDialog(undefined)}
            actions={[{ label: '자동 정리', primary: true, run: arrange }]}>
            <p>노드 {model.byTitle.size}개를 자동 배치로 다시 놓고, 각 노드 머리글의 <code>position:</code> 을 새 자리로 적습니다.</p>
            <p className="muted">파일 {fileCount}개가 '저장 안 됨' 이 됩니다. Ctrl+Z 로 한 번에 되돌릴 수 있습니다.</p>
          </GDialog>
        );
      })()}
    </div>
  );
}

function short(s: string) {
  return s.length > 20 ? s.slice(0, 19) + '…' : s;
}

// ---------------- 판 순서 패널 ----------------

function OrderPanel({ o, onChange, onOpen, onFocus }: {
  o: OrderInfo; onChange: (seq: string[], label: string) => void; onOpen: () => void; onFocus: (title: string) => void;
}) {
  const [open, setOpen] = usePersistent('ss.orderPanel', true);
  const move = (i: number, d: -1 | 1) => {
    const s = [...o.sequence];
    const j = i + d;
    if (j < 0 || j >= s.length) return;
    [s[i], s[j]] = [s[j]!, s[i]!];
    onChange(s, `판 순서: ${o.sequence[i]} ${d < 0 ? '앞으로' : '뒤로'}`);
  };
  return (
    <section className={`order-panel ${open ? '' : 'closed'}`} aria-label={`판 순서 (${o.node})`}>
      <div className="op-head">
        <button className="op-toggle" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? '접기' : '펼치기'}>
          <Icon name="layers" size={13} /><b>판 순서</b><span className="muted">{o.sequence.length}판</span>
          <Icon name="chevronDown" size={13} className={`op-chev ${open ? '' : 'up'}`} />
        </button>
        <button className="icon-btn tiny" onClick={onOpen} title={`${o.node} 노드를 쓰기 화면에서 열기`} aria-label="순서 노드 쓰기 화면에서 열기"><Icon name="pen" size={12} /></button>
      </div>
      {open && <>
        <p className="op-hint">굵은 선의 끝을 끌어 다른 판에 놓으면 그 판으로 건너뜁니다. 여기서 순서를 옮기거나 빼고 넣을 수도 있습니다.</p>
        <ol className="op-list">
          {o.sequence.map((t, i) => (
            <li key={t}>
              <span className="op-no">{i + 1}</span>
              <button className="op-name" onClick={() => onFocus(t)} title="흐름도에서 보기">{t}</button>
              <button className="icon-btn tiny" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`${t} 앞으로`} title="앞으로"><Icon name="chevronDown" size={12} className="up" /></button>
              <button className="icon-btn tiny" onClick={() => move(i, 1)} disabled={i === o.sequence.length - 1} aria-label={`${t} 뒤로`} title="뒤로"><Icon name="chevronDown" size={12} /></button>
              <button className="icon-btn tiny" onClick={() => onChange(o.sequence.filter((x) => x !== t), `판 순서에서 ${t} 빼기`)}
                disabled={o.sequence.length <= 1 && !o.end} aria-label={`${t} 순서에서 빼기`} title="순서에서 빼기"><Icon name="x" size={12} /></button>
            </li>
          ))}
          {o.end && <li className="op-end"><span className="op-no"><Icon name="arrowRight" size={11} /></span><button className="op-name" onClick={() => onFocus(o.end!)}>{o.end}</button><span className="muted small">끝</span></li>}
        </ol>
        {o.missing.length > 0 && <>
          <div className="op-label">순서에 없음</div>
          <ul className="op-list op-missing">
            {o.missing.map((t) => (
              <li key={t}>
                <button className="op-name" onClick={() => onFocus(t)} title="흐름도에서 보기">{t}</button>
                <button className="small ghost" onClick={() => onChange([...o.sequence, t], `판 순서에 ${t} 넣기`)} aria-label={`${t} 를 순서 끝에 넣기`}><Icon name="plus" size={12} />넣기</button>
              </li>
            ))}
          </ul>
        </>}
      </>}
    </section>
  );
}

// ---------------- 잇기 메뉴 ----------------

function ConnectMenuView({ menu, orderItem, onJump, onOption, onStep, onClose }: {
  menu: ConnectMenu; orderItem?: { label: ReactNode; go: () => void };
  onJump: () => void; onOption: (text: string) => void; onStep: (s: ConnectMenu['step']) => void; onClose: () => void;
}) {
  const [text, setText] = useState('');
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (menu.step === 'menu') first.current?.focus(); }, [menu.step]);
  return (
    <div className="connect-menu" role="menu" aria-label={`${menu.from} 에서 ${menu.to} 로 잇기`} style={{ left: Math.max(8, menu.x), top: Math.max(8, menu.y) }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="cm-head"><b>{menu.from}</b><Icon name="arrowRight" size={12} /><b>{menu.to}</b></div>
      {menu.step === 'menu' ? <>
        {orderItem && <button ref={first} role="menuitem" className="cm-item cm-order" onClick={orderItem.go}><Icon name="layers" size={13} /><span>{orderItem.label}</span></button>}
        <button ref={orderItem ? undefined : first} role="menuitem" className="cm-item" onClick={onJump}>
          <Icon name="arrowRight" size={13} /><span>넘어가기 <code>{'<<jump>>'}</code></span>
        </button>
        <button role="menuitem" className="cm-item" onClick={() => onStep('option')}>
          <Icon name="chevronDown" size={13} /><span>선택지 <code>{'-> 글'}</code> + 안에 <code>{'<<jump>>'}</code></span>
        </button>
        <button role="menuitem" className="cm-item cm-cancel" onClick={onClose}>그만두기 <kbd>Esc</kbd></button>
      </> : (
        <div className="cm-option">
          <label htmlFor="cm-option-text">선택지 글</label>
          <input id="cm-option-text" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 광맥으로 간다"
            onKeyDown={(e) => { if (composing(e)) return; if (e.key === 'Enter' && text.trim()) onOption(text); if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} />
          <div className="cm-actions">
            <button className="small ghost" onClick={() => onStep('menu')}>뒤로</button>
            <button className="small primary" disabled={!text.trim()} onClick={() => onOption(text)}>넣기</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------- 상자 ----------------

interface DialogAction { label: string; primary?: boolean; danger?: boolean; run: () => Promise<unknown> | unknown }

/** 화면 안 확인 상자(ai/AiBar 의 Confirm 과 같은 모양, 단추 여럿) */
function GDialog({ title, children, actions, onClose }: { title: string; children: ReactNode; actions: DialogAction[]; onClose: () => void }) {
  const [working, setWorking] = useState(false);
  const main = useRef<HTMLButtonElement>(null);
  useEffect(() => { main.current?.focus(); }, []);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !working) onClose(); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && !working) { e.stopPropagation(); onClose(); } }}>
      <div className="graph-dialog" role="alertdialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        <div className="gd-body">{children}</div>
        <div className="gd-actions">
          <button className="ghost" onClick={onClose} disabled={working}>그만두기</button>
          {actions.map((a, i) => (
            <button key={a.label} ref={i === actions.length - 1 ? main : undefined} className={a.danger ? 'danger' : a.primary ? 'primary' : ''} disabled={working}
              onClick={async () => { setWorking(true); try { await a.run(); } finally { setWorking(false); } }}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function DeleteDialog({ edge, place, onDelete, onOpen, onClose }: {
  edge: JumpEdge; place: JumpPlace; onDelete: (from: number, to: number, label: string) => void; onOpen: () => void; onClose: () => void;
}) {
  const where = <span className="muted">{edge.file.split('/').pop()}:{place.line}</span>;
  if (place.kind === 'conditional') {
    return (
      <GDialog title="조건 안의 넘어가기입니다" onClose={onClose} actions={[{ label: '쓰기 화면에서 열기', primary: true, run: onOpen }]}>
        <p><code>{place.text}</code> {where}</p>
        <p>이 줄은 <code>{'<<if>>'}</code>(또는 <code>{'<<once>>'}</code>) 안에 있어서 흐름도에서 지우지 않습니다. 조건이 함께 바뀌지 않게 쓰기 화면에서 고쳐 주세요.</p>
      </GDialog>
    );
  }
  if (place.kind === 'option') {
    return (
      <GDialog title="선택지 안의 넘어가기입니다" onClose={onClose} actions={[
        { label: 'jump 줄만 지우기', run: () => onDelete(place.line, place.line, `선 지우기 ${edge.from} → ${edge.to}`) },
        { label: '선택지 통째로 지우기', danger: true, run: () => onDelete(place.optionLine, place.optionEnd, `선택지 「${short(place.optionText)}」 지우기`) },
      ]}>
        <p>선택지 「<b>{place.optionText}</b>」 안의 <code>{place.text}</code> {where}</p>
        <p className="muted">통째로 지우면 선택지 줄부터 그 안의 {place.optionEnd - place.optionLine + 1}줄을 모두 지웁니다.{place.onlyJump ? ' jump 줄만 지우면 선택지는 고른 뒤 아래로 이어집니다.' : ''}</p>
      </GDialog>
    );
  }
  return (
    <GDialog title="선을 지울까요?" onClose={onClose} actions={[{ label: '지우기', danger: true, run: () => onDelete(place.line, place.line, `선 지우기 ${edge.from} → ${edge.to}`) }]}>
      <p><code>{place.text}</code> 줄을 지웁니다. {where}</p>
    </GDialog>
  );
}

function NewNodeDialog({ files, file, titles, onCreate, onClose }: {
  files: string[]; file: string; titles: string[]; onCreate: (title: string, file: string) => void; onClose: () => void;
}) {
  const [raw, setRaw] = useState('');
  const [target, setTarget] = useState(file);
  const title = suggestTitle(raw);
  const error = raw.trim() ? checkNodeTitle(title, titles) : '노드 제목을 적어 주세요.';
  const changed = raw.trim() !== '' && title !== raw.trim();
  const submit = () => { if (!error) onCreate(title, target); };
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="graph-dialog" role="dialog" aria-modal="true" aria-label="새 노드">
        <h3>새 노드</h3>
        <div className="gd-body">
          <label className="gd-field"><span>제목</span>
            <input autoFocus value={raw} onChange={(e) => setRaw(e.target.value)} placeholder="예: 판72_본밤"
              onKeyDown={(e) => { if (!composing(e) && e.key === 'Enter') submit(); }} />
          </label>
          <div className={`gd-check ${error ? 'bad' : ''}`} aria-live="polite">
            {error && raw.trim() ? error : changed ? <>이렇게 들어갑니다: <code>title: {title}</code></> : error ?? '쓸 수 있는 제목입니다.'}
          </div>
          <label className="gd-field"><span>넣을 파일</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {files.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
          <p className="muted small">그 파일 끝에 <code>title:</code> · <code>position:</code> 머리글과 빈 몸통을 붙입니다. 띄어쓰기·기호는 <code>_</code> 로, 숫자로 시작하면 앞에 <code>_</code> 를 붙입니다.</p>
        </div>
        <div className="gd-actions">
          <button className="ghost" onClick={onClose}>그만두기</button>
          <button className="primary" disabled={!!error} onClick={submit}>만들기</button>
        </div>
      </div>
    </div>
  );
}
