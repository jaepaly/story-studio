// 집필 점검. 문법 오류는 parse 단계에서 나오고, 여기서는 파일을 넘나드는 점검을 한다.

import type { Diagnostic, LineText, Stmt, YarnNode } from './yarn/ast.js';
import { variablesIn, walk } from './yarn/parse.js';
import type { Character, Project } from './project.js';

/** Yarn Spinner for Unity 에 기본으로 있는 명령 */
const BUILTIN_COMMANDS = new Set(['wait', 'stop']);

interface NodeRef { node: YarnNode; file: string }

export function runChecks(project: Project): Diagnostic[] {
  const out: Diagnostic[] = [...project.diagnostics];
  for (const f of project.files) out.push(...f.diagnostics);

  const nodes = new Map<string, NodeRef[]>();
  for (const f of project.files) for (const n of f.nodes) {
    const list = nodes.get(n.title) ?? [];
    list.push({ node: n, file: f.path });
    nodes.set(n.title, list);
  }

  // 같은 제목 노드 (when: 머리글이 있으면 같은 제목 여럿이 허용된다 — 노드 묶음)
  for (const [title, refs] of nodes) {
    if (refs.length < 2) continue;
    if (refs.every((r) => r.node.headers.some((h) => h.key === 'when'))) continue;
    for (const r of refs.slice(1)) {
      out.push(diag('error', 'duplicate', r, r.node.line, `노드 제목 "${title}"이 이미 있습니다(${refs[0]!.file}:${refs[0]!.node.line}).`));
    }
  }

  const { config } = project;
  const declared = new Map<string, { file: string; line: number; node: string }>();
  const assigned = new Set<string>();
  const read = new Map<string, { file: string; line: number; node: string }[]>();
  const jumpTargets = new Map<string, Set<string>>(); // 노드 → 갈 수 있는 노드
  let dynamicJump = false;

  const speakers = new Map<string, string>(); // 이름·별칭 → 인물 이름
  for (const c of project.characters) {
    speakers.set(c.이름, c.이름);
    for (const a of c.별칭) speakers.set(a, c.이름);
  }
  const charByName = new Map(project.characters.map((c) => [c.이름, c]));
  const commands = config.명령 ? new Set([...config.명령, ...BUILTIN_COMMANDS]) : undefined;
  const tagPrefixes = config.태그;

  for (const f of project.files) {
    for (const n of f.nodes) {
      const ref = { node: n, file: f.path };
      const targets = new Set<string>();
      jumpTargets.set(n.title, targets);
      const addRead = (expr: string | undefined, line: number) => {
        if (!expr) return;
        for (const v of variablesIn(expr)) {
          const l = read.get(v) ?? [];
          l.push({ file: f.path, line, node: n.title });
          read.set(v, l);
        }
      };
      const checkLine = (lt: LineText, line: number) => {
        lt.expressions.forEach((e) => addRead(e, line));
        addRead(lt.condition, line);
        if (lt.speaker && project.characters.length && !lt.speaker.includes('{')) {
          if (!speakers.has(lt.speaker)) {
            out.push(diag('warning', 'speaker', ref, line, `인물 카드에 없는 화자 "${lt.speaker}" 입니다. 새 인물이면 카드를 만들고, 대사 안 콜론이면 \\: 로 씁니다.`));
          }
        }
        const who = lt.speaker ? charByName.get(speakers.get(lt.speaker) ?? '') : undefined;
        for (const d of lineTextIssues(lt, who, tagPrefixes)) out.push(diag(d.severity, d.code, ref, line, d.message));
      };

      walk(n.body, (s: Stmt) => {
        switch (s.kind) {
          case 'line': case 'option': case 'lineGroup': checkLine(s, s.line); break;
          case 'declare':
            if (declared.has(s.variable)) {
              const d = declared.get(s.variable)!;
              out.push(diag('error', 'variable', ref, s.line, `변수 ${s.variable} 가 이미 선언되어 있습니다(${d.file}:${d.line}).`));
            } else declared.set(s.variable, { file: f.path, line: s.line, node: n.title });
            addRead(s.expression, s.line);
            break;
          case 'set': assigned.add(s.variable); addRead(s.expression, s.line); break;
          case 'if': for (const c of s.clauses) addRead(c.condition, c.line); break;
          case 'once': addRead(s.condition, s.line); break;
          case 'jump':
            if (s.target) {
              targets.add(s.target);
              if (!nodes.has(s.target)) out.push(diag('error', 'jump', ref, s.line, `없는 노드 "${s.target}" 로 넘어갑니다.`));
            } else { dynamicJump = true; addRead(s.expression, s.line); }
            break;
          case 'command': {
            for (const m of s.args.matchAll(/\{([^}]*)\}/gu)) addRead(m[1], s.line);
            if (commands && !commands.has(s.name)) {
              out.push(diag('warning', 'command', ref, s.line, `게임에 등록하지 않은 명령 <<${s.name}>> 입니다. story-studio.json 의 "명령" 에 넣거나 이름을 확인하세요.`));
            }
            break;
          }
          default: break;
        }
      });
    }
  }

  // 변수
  const gameVars = new Set(config.게임변수 ?? []);
  for (const [v, uses] of read) {
    if (declared.has(v) || assigned.has(v) || gameVars.has(v)) continue;
    const u = uses[0]!;
    out.push({ severity: 'warning', code: 'variable', file: u.file, line: u.line, node: u.node,
      message: `변수 ${v} 가 선언되지도, 값이 들어가지도 않습니다. 게임이 넣는 값이면 "게임변수" 에 적습니다.` });
  }
  for (const [v, d] of declared) {
    if (!read.has(v) && !gameVars.has(v)) {
      out.push({ severity: 'info', code: 'variable', file: d.file, line: d.line, node: d.node, message: `변수 ${v} 를 선언했지만 읽는 곳이 없습니다.` });
    }
  }

  // 도달 못 하는 노드
  if (config.시작노드?.length && !dynamicJump) {
    const seen = new Set<string>();
    const stack = [...config.시작노드];
    for (const s of config.시작노드) if (!nodes.has(s)) {
      out.push({ severity: 'error', code: 'reach', file: 'story-studio.json', line: 1, message: `시작노드 "${s}" 가 없습니다.` });
    }
    while (stack.length) {
      const t = stack.pop()!;
      if (seen.has(t)) continue;
      seen.add(t);
      for (const nx of jumpTargets.get(t) ?? []) stack.push(nx);
    }
    for (const [title, refs] of nodes) if (!seen.has(title)) {
      const r = refs[0]!;
      out.push(diag('warning', 'reach', r, r.node.line, `시작노드에서 갈 수 없는 노드 "${title}" 입니다. 게임이 직접 부르는 노드면 "시작노드" 에 적습니다.`));
    }
  }

  return out.sort(byPlace);
}

/** 대사 줄 하나만 보고 알 수 있는 문제(인물 금지 표현·말투 규칙, [ ] 마크업, 정해 두지 않은 태그). AI 후보 미리 점검에도 쓴다 */
export function lineTextIssues(lt: LineText, who: Character | undefined, tagPrefixes?: string[]): { severity: Diagnostic['severity']; code: string; message: string }[] {
  const out: { severity: Diagnostic['severity']; code: string; message: string }[] = [];
  if (who) {
    for (const w of who.금지) if (lt.text.includes(w)) {
      out.push({ severity: 'warning', code: 'voice', message: `${who.이름}의 금지 표현 "${w}" 이 들어 있습니다.` });
    }
    for (const re of who.금지정규식) {
      let r: RegExp;
      try { r = new RegExp(re, 'u'); } catch { continue; }
      if (r.test(lt.text)) out.push({ severity: 'warning', code: 'voice', message: `${who.이름}의 말투 규칙(${re})에 걸립니다.` });
    }
  }
  if (/(?<!\\)\[/u.test(lt.text)) {
    out.push({ severity: 'info', code: 'markup', message: '[ ] 는 Yarn 마크업으로 읽힙니다. 글자 그대로 보이게 하려면 \\[ \\] 로 씁니다.' });
  }
  if (tagPrefixes) for (const t of lt.tags) {
    if (!tagPrefixes.some((p) => t.startsWith(p))) {
      out.push({ severity: 'warning', code: 'tag', message: `정해 두지 않은 태그 #${t} 입니다. 대사 안의 # 이면 \\# 로 씁니다.` });
    }
  }
  return out;
}

function diag(severity: Diagnostic['severity'], code: string, ref: NodeRef, line: number, message: string): Diagnostic {
  return { severity, code, message, file: ref.file, line, node: ref.node.title };
}

const ORDER = { error: 0, warning: 1, info: 2 } as const;
function byPlace(a: Diagnostic, b: Diagnostic) {
  return a.file.localeCompare(b.file) || a.line - b.line || ORDER[a.severity] - ORDER[b.severity];
}
