// 흐름도 배치: position 머리글이 있는 노드는 그 자리, 없는 노드만 dagre 로 놓는다.
// 위치 없는 노드는 가장 가까운(선으로 이어진) 자리 잡힌 노드 옆에, dagre 가 정한 거리만큼 떨어뜨려 둔다.
import dagre from '@dagrejs/dagre';
import type { Point } from '../../../src/yarn/structure';

export type BoxKind = 'story' | 'missing' | 'order';
export const SIZE: Record<BoxKind, { w: number; h: number }> = {
  story: { w: 232, h: 104 },
  missing: { w: 232, h: 60 },
  order: { w: 196, h: 58 },
};

export interface LayoutNode { id: string; kind: BoxKind; fixed?: Point }
export interface LayoutEdge { from: string; to: string }

/** dagre 만으로 놓은 자리(왼쪽 위 모서리) */
export function dagreLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Point> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: 84 });
  g.setDefaultEdgeLabel(() => ({}));
  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) g.setNode(n.id, { width: SIZE[n.kind].w, height: SIZE[n.kind].h });
  for (const e of edges) if (ids.has(e.from) && ids.has(e.to) && e.from !== e.to) g.setEdge(e.from, e.to);
  dagre.layout(g);
  const out = new Map<string, Point>();
  for (const n of nodes) {
    const p = g.node(n.id);
    out.set(n.id, { x: Math.round(p.x - SIZE[n.kind].w / 2), y: Math.round(p.y - SIZE[n.kind].h / 2) });
  }
  return out;
}

/**
 * 고정 자리(머리글)와 지난번 화면 자리(prev)를 지키고, 새로 나온 노드만 자리를 찾는다.
 * prev 를 쓰는 까닭: 노드 하나를 끌어 놓을 때 위치 없는 다른 노드들이 따라 움직이지 않게.
 */
export function layout(nodes: LayoutNode[], edges: LayoutEdge[], prev: Map<string, Point>): Map<string, Point> {
  const auto = dagreLayout(nodes, edges);
  const known = new Map<string, Point>();
  for (const n of nodes) {
    if (n.fixed) known.set(n.id, n.fixed);
    else if (prev.has(n.id)) known.set(n.id, prev.get(n.id)!);
  }
  if (known.size === 0) return auto;

  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }
  const kind = new Map(nodes.map((n) => [n.id, n.kind]));
  const placed = new Map(known);
  const rects = () => [...placed].map(([id, p]) => ({ ...p, w: SIZE[kind.get(id) ?? 'story'].w, h: SIZE[kind.get(id) ?? 'story'].h }));
  const right = Math.max(...[...known].map(([id, p]) => p.x + SIZE[kind.get(id) ?? 'story'].w));
  const loose = nodes.filter((n) => !known.has(n.id));
  const looseLeft = Math.min(...loose.map((n) => auto.get(n.id)!.x));

  for (const n of loose) {
    // 선으로 이어진 가장 가까운 자리 잡힌 노드
    let anchor: string | undefined;
    const seen = new Set([n.id]);
    const queue = [n.id];
    while (queue.length && !anchor) {
      const t = queue.shift()!;
      for (const j of adj.get(t) ?? []) {
        if (seen.has(j)) continue;
        if (known.has(j)) { anchor = j; break; }
        seen.add(j); queue.push(j);
      }
    }
    const d = auto.get(n.id)!;
    let p: Point = anchor
      ? { x: known.get(anchor)!.x + d.x - auto.get(anchor)!.x, y: known.get(anchor)!.y + d.y - auto.get(anchor)!.y }
      : { x: right + 160 + d.x - looseLeft, y: d.y };
    // 겹치면 아래로 비킨다
    const { w, h } = SIZE[n.kind];
    for (let k = 0; k < 60; k++) {
      const hit = rects().some((r) => p.x < r.x + r.w + 16 && p.x + w + 16 > r.x && p.y < r.y + r.h + 16 && p.y + h + 16 > r.y);
      if (!hit) break;
      p = { x: p.x, y: p.y + h + 28 };
    }
    placed.set(n.id, p);
  }
  return placed;
}
