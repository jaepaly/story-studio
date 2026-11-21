// 읽기 보기: 대본처럼 읽는 화면(읽기 전용). 줄을 누르면 쓰기 화면의 그 블록으로 간다.
// 고치기는 쓰기 화면의 블록 편집기(blocks/)에서 한다.
import type { ReactElement, ReactNode } from 'react';
import type { Diagnostic, Stmt, YarnFile } from '../../src/yarn/ast';
import { speakerColor } from './util';
import { ReadNoteButton, type ReadNotes } from './notes/ReadNoteButton';

interface Props {
  file: YarnFile;
  diagnostics: Diagnostic[];
  onLine: (line: number) => void;
  onJump: (title: string) => void;
  /** 줄 메모 표시·추가 (notes/) */
  notes?: ReadNotes;
}

interface Ctx { byLine: Map<number, Diagnostic[]>; onLine: (n: number) => void; onJump: (t: string) => void; notes?: ReadNotes }

const OPEN = '눌러서 쓰기 화면의 이 블록으로';

export function ReadView({ file, diagnostics, onLine, onJump, notes }: Props) {
  const byLine = new Map<number, Diagnostic[]>();
  for (const d of diagnostics) { const l = byLine.get(d.line) ?? []; l.push(d); byLine.set(d.line, l); }
  const ctx: Ctx = { byLine, onLine, onJump, notes };
  return (
    <div className="read">
      <article className="read-page">
        <div className="read-file">{file.path}</div>
        {file.nodes.map((n, i) => (
          <section key={n.title + n.line} id={`read-${n.title}`} className="scene">
            <header className="scene-head" onClick={() => onLine(n.line)} title="쓰기 화면에서 열기">
              <span className="scene-no">{String(i + 1).padStart(2, '0')}</span>
              <h2>{n.title}</h2>
              {n.headers.filter((h) => h.key !== 'title').map((h) => <span key={h.key} className="chip">{h.key}: {h.value}</span>)}
            </header>
            <Stmts stmts={n.body} ctx={ctx} />
            {n.body.length === 0 && <p className="r-empty">아직 아무것도 쓰지 않은 노드입니다.</p>}
          </section>
        ))}
        {file.nodes.length === 0 && <p className="r-empty">노드가 없습니다. 쓰기 화면에서 '새 노드' 로 시작해 보세요.</p>}
      </article>
    </div>
  );
}

function Mark({ ds }: { ds?: Diagnostic[] }) {
  if (!ds?.length) return null;
  const worst = ds.some((d) => d.severity === 'error') ? 'error' : ds.some((d) => d.severity === 'warning') ? 'warning' : 'info';
  return <span className={`mark ${worst}`} title={ds.map((d) => d.message).join('\n')} />;
}

function Text({ text }: { text: string }) {
  const parts = text.split(/(\{[^}]*\})/u);
  // 파서가 남겨 둔 막음 글자(\[ \] \:)는 게임에서처럼 글자만 보인다
  return <>{parts.map((p, i) => (p.startsWith('{') ? <span key={i} className="expr">{p}</span> : p.replace(/\\([[\]:])/gu, '$1')))}</>;
}

/** 화자 칸과 대사 칸이 있는 한 줄. 화자 칸을 비우면 지문·연출 줄이 된다. */
function Row({ line, ds, who, className = '', onClick, children, notes, title }: {
  line: number; ds?: Diagnostic[]; who?: string; className?: string; onClick?: () => void; children: ReactNode; notes?: ReadNotes; title?: string;
}) {
  return (
    <div className={`r-row ${className}`} data-line={line} onClick={onClick} title={title}>
      <Mark ds={ds} />
      <span className="who" style={who ? { color: speakerColor(who) } : undefined}>{who}</span>
      <span className="say">{children}</span>
      <ReadNoteButton line={line} notes={notes} />
    </div>
  );
}

type OptionLike = Extract<Stmt, { kind: 'option' | 'lineGroup' }>;

function Stmts({ stmts, ctx }: { stmts: Stmt[]; ctx: Ctx }) {
  const { byLine, onLine, onJump } = ctx;
  const out: ReactElement[] = [];
  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i]!;
    const ds = byLine.get(s.line);
    switch (s.kind) {
      case 'line':
        out.push(
          <Row key={i} line={s.line} ds={ds} notes={ctx.notes} who={s.speaker} className={s.speaker ? '' : 'narration'} onClick={() => onLine(s.line)} title={OPEN}>
            <Text text={s.text} />
            {s.condition && <span className="cond">조건 {s.condition}</span>}
            {s.tags.filter((t) => !t.startsWith('line:')).map((t) => <span key={t} className="chip tag">#{t}</span>)}
          </Row>,
        );
        break;
      case 'option': case 'lineGroup': {
        // 붙어 있는 선택지를 한 묶음으로
        const group: OptionLike[] = [s];
        while (i + 1 < stmts.length) {
          const nx = stmts[i + 1]!;
          if (nx.kind !== s.kind || nx.newGroup) break;
          group.push(nx); i++;
        }
        out.push(
          <div key={i} className={`r-block ${s.kind === 'option' ? 'choice' : 'random'}`}>
            <div className="r-block-label">{s.kind === 'option' ? `선택지 ${group.length}개` : '무작위 대사'}</div>
            {group.map((o, k) => (
              <div key={k} className="r-opt">
                <div className="r-opt-line" data-line={o.line} onClick={() => onLine(o.line)} title={OPEN}>
                  <Mark ds={byLine.get(o.line)} />
                  <span className="r-opt-mark">{s.kind === 'option' ? '▸' : '∗'}</span>
                  {o.speaker && <span className="r-opt-who" style={{ color: speakerColor(o.speaker) }}>{o.speaker}</span>}
                  <span className="r-opt-text"><Text text={o.text} /></span>
                  {o.condition && <span className="cond">조건 {o.condition}</span>}
                  <ReadNoteButton line={o.line} notes={ctx.notes} />
                </div>
                {o.body.length > 0 && <div className="r-branch"><Stmts stmts={o.body} ctx={ctx} /></div>}
              </div>
            ))}
          </div>,
        );
        break;
      }
      case 'if':
        out.push(
          <div key={i} className="r-block cond-block">
            {s.clauses.map((c, k) => (
              <div key={k} className="r-clause">
                <div className="r-block-label" onClick={() => onLine(c.line)} title={OPEN}>
                  <Mark ds={byLine.get(c.line)} />
                  {k === 0 ? '만약' : c.condition ? '아니고 만약' : '그 밖에는'} {c.condition && <code>{c.condition}</code>}
                </div>
                <div className="r-branch"><Stmts stmts={c.body} ctx={ctx} /></div>
              </div>
            ))}
          </div>,
        );
        break;
      case 'once':
        out.push(
          <div key={i} className="r-block cond-block">
            <div className="r-clause">
              <div className="r-block-label" onClick={() => onLine(s.line)}>처음 한 번 {s.condition && <code>{s.condition}</code>}</div>
              <div className="r-branch"><Stmts stmts={s.body} ctx={ctx} /></div>
            </div>
            {s.elseBody.length > 0 && (
              <div className="r-clause">
                <div className="r-block-label">두 번째부터</div>
                <div className="r-branch"><Stmts stmts={s.elseBody} ctx={ctx} /></div>
              </div>
            )}
          </div>,
        );
        break;
      case 'jump':
        out.push(
          <Row key={i} line={s.line} ds={ds} notes={ctx.notes} className="r-jump">
            <button className="jump-link" onClick={() => (s.target ? onJump(s.target) : onLine(s.line))}
              title={s.target ? `${s.target} 노드로` : '식으로 정한 노드'}>
              {s.detour ? '⤷ 다녀오기' : '→'} {s.target ?? `{${s.expression}}`}
            </button>
          </Row>,
        );
        break;
      case 'command':
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} className="r-dir" onClick={() => onLine(s.line)} title={OPEN}><span className="dir-name">{s.name}</span> {s.args}</Row>);
        break;
      case 'set':
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} className="r-dir var" onClick={() => onLine(s.line)} title={OPEN}>값 <span className="expr">{s.variable}</span> {s.op} {s.expression}</Row>);
        break;
      case 'declare':
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} className="r-dir var" onClick={() => onLine(s.line)} title={OPEN}>변수 <span className="expr">{s.variable}</span> = {s.expression}</Row>);
        break;
      case 'return':
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} className="r-jump"><span className="jump-link static">↩ 돌아가기</span></Row>);
        break;
      default:
        break;
    }
  }
  return <>{out}</>;
}
