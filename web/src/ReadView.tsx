// 읽기 보기: 대본처럼 읽는 화면. 줄을 누르면 쓰기 화면의 그 줄로 간다.
import type { Diagnostic, Stmt, YarnFile } from '../../src/yarn/ast';
import { speakerColor } from './util';

interface Props {
  file: YarnFile;
  diagnostics: Diagnostic[];
  onLine: (line: number) => void;
  onJump: (title: string) => void;
}

export function ReadView({ file, diagnostics, onLine, onJump }: Props) {
  const byLine = new Map<number, Diagnostic[]>();
  for (const d of diagnostics) { const l = byLine.get(d.line) ?? []; l.push(d); byLine.set(d.line, l); }
  return (
    <div className="read">
      {file.nodes.map((n) => (
        <section key={n.title + n.line} id={`read-${n.title}`} className="read-node">
          <h3 onClick={() => onLine(n.line)}>
            {n.title}
            {n.headers.map((h) => <span key={h.key} className="chip">{h.key}: {h.value}</span>)}
          </h3>
          <Stmts stmts={n.body} byLine={byLine} onLine={onLine} onJump={onJump} />
          {n.body.length === 0 && <p className="muted">(빈 노드)</p>}
        </section>
      ))}
      {file.nodes.length === 0 && <p className="muted">노드가 없습니다. 쓰기 화면에서 title: 로 시작해 보세요.</p>}
    </div>
  );
}

function Mark({ ds }: { ds?: Diagnostic[] }) {
  if (!ds?.length) return null;
  const worst = ds.some((d) => d.severity === 'error') ? 'error' : ds.some((d) => d.severity === 'warning') ? 'warning' : 'info';
  return <span className={`mark ${worst}`} title={ds.map((d) => d.message).join('\n')}>●</span>;
}

function Text({ text }: { text: string }) {
  const parts = text.split(/(\{[^}]*\})/u);
  return <>{parts.map((p, i) => (p.startsWith('{') ? <span key={i} className="expr">{p}</span> : p))}</>;
}

function Stmts({ stmts, byLine, onLine, onJump }: { stmts: Stmt[]; byLine: Map<number, Diagnostic[]>; onLine: (n: number) => void; onJump: (t: string) => void }) {
  return (
    <>
      {stmts.map((s, i) => {
        const ds = byLine.get(s.line);
        switch (s.kind) {
          case 'line':
            return (
              <div key={i} className="r-line" onClick={() => onLine(s.line)}>
                <Mark ds={ds} />
                {s.speaker
                  ? <><span className="who" style={{ color: speakerColor(s.speaker) }}>{s.speaker}</span><span className="say"><Text text={s.text} /></span></>
                  : <span className="say narration"><Text text={s.text} /></span>}
                {s.condition && <span className="cond">조건 {s.condition}</span>}
                {s.tags.filter((t) => !t.startsWith('line:')).map((t) => <span key={t} className="chip tag">#{t}</span>)}
              </div>
            );
          case 'option': case 'lineGroup':
            return (
              <div key={i} className={`r-option ${s.newGroup ? 'first' : ''}`}>
                <div className="r-line" onClick={() => onLine(s.line)}>
                  <Mark ds={ds} />
                  <span className="opt-mark">{s.kind === 'option' ? '선택' : '무작위'}</span>
                  {s.speaker && <span className="who" style={{ color: speakerColor(s.speaker) }}>{s.speaker}</span>}
                  <span className="say"><Text text={s.text} /></span>
                  {s.condition && <span className="cond">조건 {s.condition}</span>}
                </div>
                <div className="indent"><Stmts stmts={s.body} byLine={byLine} onLine={onLine} onJump={onJump} /></div>
              </div>
            );
          case 'if':
            return (
              <div key={i} className="r-if">
                {s.clauses.map((c, k) => (
                  <div key={k}>
                    <div className="r-cond" onClick={() => onLine(c.line)}>
                      <Mark ds={byLine.get(c.line)} />{k === 0 ? '만약' : c.condition ? '아니고 만약' : '그 밖'} {c.condition && <code>{c.condition}</code>}
                    </div>
                    <div className="indent"><Stmts stmts={c.body} byLine={byLine} onLine={onLine} onJump={onJump} /></div>
                  </div>
                ))}
              </div>
            );
          case 'once':
            return (
              <div key={i} className="r-if">
                <div className="r-cond" onClick={() => onLine(s.line)}>처음 한 번 {s.condition && <code>{s.condition}</code>}</div>
                <div className="indent"><Stmts stmts={s.body} byLine={byLine} onLine={onLine} onJump={onJump} /></div>
                {s.elseBody.length > 0 && <>
                  <div className="r-cond">두 번째부터</div>
                  <div className="indent"><Stmts stmts={s.elseBody} byLine={byLine} onLine={onLine} onJump={onJump} /></div>
                </>}
              </div>
            );
          case 'jump':
            return (
              <div key={i} className="r-jump" onClick={() => (s.target ? onJump(s.target) : onLine(s.line))}>
                <Mark ds={ds} />{s.detour ? '⤷ 다녀오기' : '→'} {s.target ?? `{${s.expression}}`}
              </div>
            );
          case 'command':
            return <div key={i} className="r-cmd" onClick={() => onLine(s.line)}><Mark ds={ds} />⚙ {s.name} <span className="muted">{s.args}</span></div>;
          case 'set':
            return <div key={i} className="r-cmd" onClick={() => onLine(s.line)}><Mark ds={ds} />값 {s.variable} {s.op} {s.expression}</div>;
          case 'declare':
            return <div key={i} className="r-cmd" onClick={() => onLine(s.line)}><Mark ds={ds} />변수 {s.variable} = {s.expression}</div>;
          case 'return':
            return <div key={i} className="r-jump">↩ 돌아가기</div>;
          default:
            return null;
        }
      })}
    </>
  );
}
