// 읽기 보기: 대본처럼 읽는 화면. 줄을 누르면 쓰기 화면의 그 줄로 간다.
// '고치기' 를 켜면 줄을 누른 자리에서 고치고, 줄 사이 + 로 넣는다(ReadEdit.tsx).
import type { ReactElement, ReactNode } from 'react';
import type { Diagnostic, Stmt, YarnFile } from '../../src/yarn/ast';
import { indentOf, stmtLastLine } from '../../src/yarn/lineEdit';
import { speakerColor } from './util';
import { usePersistent } from './prefs';
import { ReadNoteButton, type ReadNotes } from './notes/ReadNoteButton';
import {
  AddOptionButton, EditBar, ExistingCommandEditor, ExistingLineEditor, SlotRow, useReadEdit,
  type EditApi, type ReadEditProps, type Slot,
} from './ReadEdit';
import './readEdit.css';

interface Props {
  file: YarnFile;
  diagnostics: Diagnostic[];
  onLine: (line: number) => void;
  onJump: (title: string) => void;
  /** 줄 메모 표시·추가 (notes/) */
  notes?: ReadNotes;
  /** 이 화면에서 고치기(buffer 글과 반영 방법). 없으면 읽기만 */
  edit?: ReadEditProps;
}

interface Ctx { byLine: Map<number, Diagnostic[]>; onLine: (n: number) => void; onJump: (t: string) => void; notes?: ReadNotes; ed?: EditApi }

/** 안이 비었을 때 넣을 자리 */
interface Box { emptyAt?: number; childIndent: string }

export function ReadView({ file, diagnostics, onLine, onJump, notes, edit }: Props) {
  const [on, setOn] = usePersistent('ss.readEdit', false);
  const re = useReadEdit(file.path, file, edit, on);
  const byLine = new Map<number, Diagnostic[]>();
  for (const d of diagnostics) { const l = byLine.get(d.line) ?? []; l.push(d); byLine.set(d.line, l); }
  const ctx: Ctx = { byLine, onLine, onJump, notes, ed: re.api };
  return (
    <div className={`read ${re.api ? 'editing' : ''}`}>
      <EditBar on={on} setOn={setOn} available={!!edit} edit={re} />
      <article className="read-page">
        <div className="read-file">{file.path}</div>
        {file.nodes.map((n, i) => (
          <section key={n.title + n.line} id={`read-${n.title}`} className="scene">
            <header className="scene-head" onClick={() => onLine(n.line)} title="쓰기 화면에서 열기">
              <span className="scene-no">{String(i + 1).padStart(2, '0')}</span>
              <h2>{n.title}</h2>
              {n.headers.filter((h) => h.key !== 'title').map((h) => <span key={h.key} className="chip">{h.key}: {h.value}</span>)}
            </header>
            <Stmts stmts={n.body} ctx={ctx} box={{ emptyAt: n.endLine, childIndent: '' }} />
            {n.body.length === 0 && !re.api && <p className="r-empty">아직 아무것도 쓰지 않은 노드입니다.</p>}
          </section>
        ))}
        {file.nodes.length === 0 && <p className="r-empty">노드가 없습니다. 쓰기 화면에서 <code>title:</code> 로 시작해 보세요.</p>}
      </article>
    </div>
  );
}

function Mark({ ds }: { ds?: Diagnostic[] }) {
  if (!ds?.length) return null;
  const worst = ds.some((d) => d.severity === 'error') ? 'error' : ds.some((d) => d.severity === 'warning') ? 'warning' : 'info';
  return <span className={`mark ${worst}`} title={ds.map((d) => d.message).join('\n')} />;
}

/** 저장 안 한 고친 줄 표시 */
function Edited({ line, ed }: { line: number; ed?: EditApi }) {
  return ed?.changed.has(line) ? <span className="r-edited" title="고침 · 아직 저장 안 함" aria-label="고침, 저장 안 함" /> : null;
}

function Text({ text }: { text: string }) {
  const parts = text.split(/(\{[^}]*\})/u);
  // 파서가 남겨 둔 막음 글자(\[ \] \:)는 게임에서처럼 글자만 보인다
  return <>{parts.map((p, i) => (p.startsWith('{') ? <span key={i} className="expr">{p}</span> : p.replace(/\\([[\]:])/gu, '$1')))}</>;
}

/** 화자 칸과 대사 칸이 있는 한 줄. 화자 칸을 비우면 지문·연출 줄이 된다. */
function Row({ line, ds, who, className = '', onClick, children, notes, ed, title }: {
  line: number; ds?: Diagnostic[]; who?: string; className?: string; onClick?: () => void; children: ReactNode; notes?: ReadNotes; ed?: EditApi; title?: string;
}) {
  return (
    <div className={`r-row ${className}`} data-line={line} onClick={onClick} title={title}>
      <Mark ds={ds} />
      <Edited line={line} ed={ed} />
      <span className="who" style={who ? { color: speakerColor(who) } : undefined}>{who}</span>
      <span className="say">{children}</span>
      <ReadNoteButton line={line} notes={notes} />
    </div>
  );
}

type OptionLike = Extract<Stmt, { kind: 'option' | 'lineGroup' }>;

/** 문장 바로 뒤에 넣는 자리 */
function slotAfter(ed: EditApi, s: Stmt, prevSpeaker?: string): Slot {
  return { at: stmtLastLine(ed.lines, s) + 1, indent: indentOf(ed.lines[s.line - 1]), prevSpeaker };
}

const speakerOf = (s: Stmt | undefined) => (s && (s.kind === 'line') ? s.speaker : undefined);

function Stmts({ stmts, ctx, box }: { stmts: Stmt[]; ctx: Ctx; box: Box }) {
  const { byLine, onLine, onJump, ed } = ctx;
  const out: ReactElement[] = [];
  /** 읽기 전용이면 쓰기 화면으로, 고치기면 그 자리에서 */
  const open = (line: number, kind?: 'line' | 'command') => () => {
    if (ed && kind && ed.canEdit(line, kind)) ed.openLine(line);
    else onLine(line);
  };
  const editTitle = (line: number, kind?: 'line' | 'command') =>
    ed ? (kind && ed.canEdit(line, kind) ? '눌러서 고치기' : '이 줄은 쓰기 화면에서 고칩니다') : undefined;

  if (ed) {
    if (stmts.length === 0) {
      if (box.emptyAt !== undefined) out.push(<SlotRow key="slot-empty" slot={{ at: box.emptyAt, indent: box.childIndent }} ed={ed} />);
    } else {
      const first = stmts[0]!;
      out.push(<SlotRow key="slot-first" slot={{ at: first.line, indent: indentOf(ed.lines[first.line - 1]) }} ed={ed} />);
    }
  }

  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i]!;
    const ds = byLine.get(s.line);
    let last: Stmt = s;
    switch (s.kind) {
      case 'line':
        if (ed?.editing?.line === s.line) {
          out.push(
            <div key={i} className="r-row editing" data-line={s.line}>
              <ExistingLineEditor line={s.line} ed={ed} variant="row" />
            </div>,
          );
          break;
        }
        out.push(
          <Row key={i} line={s.line} ds={ds} notes={ctx.notes} ed={ed} who={s.speaker} className={s.speaker ? '' : 'narration'}
            onClick={open(s.line, 'line')} title={editTitle(s.line, 'line')}>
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
        last = group[group.length - 1]!;
        const marker = s.kind === 'option' ? '-> ' : '=> ';
        out.push(
          <div key={i} className={`r-block ${s.kind === 'option' ? 'choice' : 'random'}`}>
            <div className="r-block-label">{s.kind === 'option' ? `선택지 ${group.length}개` : '무작위 대사'}</div>
            {group.map((o, k) => (
              <div key={k} className="r-opt">
                {ed?.editing?.line === o.line
                  ? <div className="r-opt-line editing" data-line={o.line}>
                      <ExistingLineEditor line={o.line} ed={ed} variant="option" extraDelete={stmtLastLine(ed.lines, o)} />
                    </div>
                  : <div className="r-opt-line" data-line={o.line} onClick={open(o.line, 'line')} title={editTitle(o.line, 'line')}>
                      <Mark ds={byLine.get(o.line)} />
                      <Edited line={o.line} ed={ed} />
                      <span className="r-opt-mark">{s.kind === 'option' ? '▸' : '∗'}</span>
                      {o.speaker && <span className="r-opt-who" style={{ color: speakerColor(o.speaker) }}>{o.speaker}</span>}
                      <span className="r-opt-text"><Text text={o.text} /></span>
                      {o.condition && <span className="cond">조건 {o.condition}</span>}
                      <ReadNoteButton line={o.line} notes={ctx.notes} />
                    </div>}
                {(o.body.length > 0 || ed) && (
                  <div className="r-branch">
                    <Stmts stmts={o.body} ctx={ctx} box={{ emptyAt: o.line + 1, childIndent: ed ? indentOf(ed.lines[o.line - 1]) + ed.unit : '' }} />
                  </div>
                )}
              </div>
            ))}
            {ed && (
              <div className="r-opt r-opt-add">
                <AddOptionButton ed={ed} random={s.kind !== 'option'}
                  slot={{ at: stmtLastLine(ed.lines, last) + 1, indent: indentOf(ed.lines[s.line - 1]), marker }} />
              </div>
            )}
          </div>,
        );
        break;
      }
      case 'if':
        out.push(
          <div key={i} className="r-block cond-block">
            {s.clauses.map((c, k) => (
              <div key={k} className="r-clause">
                <div className="r-block-label" onClick={() => onLine(c.line)} title={ed ? '조건은 쓰기 화면에서 고칩니다' : undefined}>
                  <Mark ds={byLine.get(c.line)} />
                  <Edited line={c.line} ed={ed} />
                  {k === 0 ? '만약' : c.condition ? '아니고 만약' : '그 밖에는'} {c.condition && <code>{c.condition}</code>}
                </div>
                <div className="r-branch">
                  <Stmts stmts={c.body} ctx={ctx} box={{ emptyAt: c.line + 1, childIndent: ed ? indentOf(ed.lines[c.line - 1]) + ed.unit : '' }} />
                </div>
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
              <div className="r-branch"><Stmts stmts={s.body} ctx={ctx} box={{ emptyAt: s.line + 1, childIndent: ed ? indentOf(ed.lines[s.line - 1]) + ed.unit : '' }} /></div>
            </div>
            {s.elseBody.length > 0 && (
              <div className="r-clause">
                <div className="r-block-label">두 번째부터</div>
                <div className="r-branch"><Stmts stmts={s.elseBody} ctx={ctx} box={{ childIndent: '' }} /></div>
              </div>
            )}
          </div>,
        );
        break;
      case 'jump':
        out.push(
          <Row key={i} line={s.line} ds={ds} notes={ctx.notes} ed={ed} className="r-jump">
            <button className="jump-link" onClick={() => (s.target ? onJump(s.target) : onLine(s.line))}
              title={s.target ? `${s.target} 노드로` : '식으로 정한 노드'}>
              {s.detour ? '⤷ 다녀오기' : '→'} {s.target ?? `{${s.expression}}`}
            </button>
          </Row>,
        );
        break;
      case 'command':
        if (ed?.editing?.line === s.line) {
          out.push(<div key={i} className="r-row editing" data-line={s.line}><ExistingCommandEditor line={s.line} ed={ed} /></div>);
          break;
        }
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} ed={ed} className="r-dir" onClick={open(s.line, 'command')} title={editTitle(s.line, 'command')}><span className="dir-name">{s.name}</span> {s.args}</Row>);
        break;
      case 'set':
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} ed={ed} className="r-dir var" onClick={open(s.line)} title={editTitle(s.line)}>값 <span className="expr">{s.variable}</span> {s.op} {s.expression}</Row>);
        break;
      case 'declare':
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} ed={ed} className="r-dir var" onClick={open(s.line)} title={editTitle(s.line)}>변수 <span className="expr">{s.variable}</span> = {s.expression}</Row>);
        break;
      case 'return':
        out.push(<Row key={i} line={s.line} ds={ds} notes={ctx.notes} ed={ed} className="r-jump"><span className="jump-link static">↩ 돌아가기</span></Row>);
        break;
      default:
        break;
    }
    if (ed) {
      const slot = slotAfter(ed, last, speakerOf(last) ?? speakerOf(stmts[i - 1]));
      out.push(<SlotRow key={`slot-${i}`} slot={slot} ed={ed} />);
    }
  }
  return <>{out}</>;
}
