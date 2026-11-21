// 화면에 넘길 프로젝트 요약: 노드 목록, 노드 사이 연결(흐름도용), 인물별 대사.

import crypto from 'node:crypto';
import { runChecks } from './checks.js';
import type { Project } from './project.js';
import type { Diagnostic, Stmt, YarnFile } from './yarn/ast.js';

export interface EdgeInfo {
  from: string;
  to: string;
  line: number;
  detour: boolean;
  /** 선택지 안에서 넘어가면 그 선택지 글 */
  option?: string;
  /** 조건 안에서 넘어가면 그 조건 */
  condition?: string;
}

export interface NodeSummary {
  title: string;
  file: string;
  line: number;
  endLine: number;
  headers: { key: string; value: string }[];
  lineCount: number;
  speakers: string[];
}

export interface SpokenLine {
  file: string;
  node: string;
  line: number;
  speaker?: string;
  text: string;
  kind: 'line' | 'option' | 'lineGroup';
}

export interface ProjectSummary {
  root: string;
  config: Project['config'];
  files: { path: string; nodes: string[] }[];
  nodes: NodeSummary[];
  edges: EdgeInfo[];
  characters: { 이름: string; 별칭: string[]; file: string; 설명?: string; lineCount: number }[];
  lines: SpokenLine[];
  diagnostics: Diagnostic[];
}

export function hashText(s: string) {
  return crypto.createHash('sha1').update(s, 'utf8').digest('hex');
}

export function summarize(project: Project): ProjectSummary {
  const nodes: NodeSummary[] = [];
  const edges: EdgeInfo[] = [];
  const lines: SpokenLine[] = [];
  for (const f of project.files) collectFile(f, nodes, edges, lines);

  const alias = new Map<string, string>();
  for (const c of project.characters) { alias.set(c.이름, c.이름); for (const a of c.별칭) alias.set(a, c.이름); }
  const count = new Map<string, number>();
  for (const l of lines) if (l.speaker) {
    const who = alias.get(l.speaker) ?? l.speaker;
    count.set(who, (count.get(who) ?? 0) + 1);
  }
  return {
    root: project.root,
    config: project.config,
    files: project.files.map((f) => ({ path: f.path, nodes: f.nodes.map((n) => n.title) })),
    nodes,
    edges,
    characters: project.characters.map((c) => ({ 이름: c.이름, 별칭: c.별칭, file: c.file, 설명: c.설명, lineCount: count.get(c.이름) ?? 0 })),
    lines,
    diagnostics: runChecks(project),
  };
}

function collectFile(f: YarnFile, nodes: NodeSummary[], edges: EdgeInfo[], lines: SpokenLine[]) {
  for (const n of f.nodes) {
    const speakers = new Set<string>();
    let lineCount = 0;
    const visit = (stmts: Stmt[], option?: string, condition?: string) => {
      for (const s of stmts) {
        switch (s.kind) {
          case 'line': case 'option': case 'lineGroup':
            lineCount++;
            if (s.speaker) speakers.add(s.speaker);
            lines.push({ file: f.path, node: n.title, line: s.line, speaker: s.speaker, text: s.text, kind: s.kind });
            if (s.kind !== 'line') visit(s.body, s.text, condition);
            break;
          case 'if':
            for (const c of s.clauses) visit(c.body, option, c.condition ?? '그 밖');
            break;
          case 'once':
            visit(s.body, option, '처음 한 번'); visit(s.elseBody, option, '두 번째부터');
            break;
          case 'jump':
            if (s.target) edges.push({ from: n.title, to: s.target, line: s.line, detour: s.detour, option, condition });
            break;
          default: break;
        }
      }
    };
    visit(n.body);
    nodes.push({
      title: n.title, file: f.path, line: n.line, endLine: n.endLine,
      headers: n.headers.map((h) => ({ key: h.key, value: h.value })),
      lineCount, speakers: [...speakers],
    });
  }
}
