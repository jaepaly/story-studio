// CodeMirror 편집기. Yarn 문법 색칠, 점검 결과 밑줄, Ctrl+S 저장.
import { useEffect, useRef } from 'react';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, Decoration } from '@codemirror/view';
import { EditorState, Compartment, RangeSetBuilder, type Extension } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { setDiagnostics, lintGutter, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';
import type { Diagnostic } from '../../src/yarn/ast';
import { setCursor } from './prefs';
// 쓰기 도움(자동 완성·삽입 단추·고치기 단추)
import { assistExtensions, quickFixes, type AssistContext } from './assist/extension';
import { EMPTY_CONTEXT } from './assist/context';
import { AssistToolbar } from './assist/Toolbar';
import './assist/assist.css';

interface YState { body: boolean; cmd: boolean; expr: number }

/** Yarn 색칠: 머리글, 화자, 명령, {표현식}, #태그, 주석, 선택지 */
const yarnLang = StreamLanguage.define<YState>({
  startState: () => ({ body: false, cmd: false, expr: 0 }),
  copyState: (s) => ({ ...s }),
  token(stream, st) {
    if (stream.sol() && !st.cmd) {
      if (stream.match(/^\s*===\s*$/)) { st.body = false; return 'keyword'; }
      if (stream.match(/^\s*---\s*$/)) { st.body = true; return 'keyword'; }
      if (!st.body) {
        if (stream.match(/^\s*\/\/.*/)) return 'comment';
        if (stream.match(/^\s*title\s*:/)) { stream.skipToEnd(); return 'heading'; }
        if (stream.match(/^\s*[^:]+:/)) { stream.skipToEnd(); return 'propertyName'; }
        stream.skipToEnd(); return null;
      }
      stream.eatSpace();
      if (stream.match('->') || stream.match('=>')) return 'operator';
      if (stream.match(/^[^:{<#\\/]+:(?=\s)/u)) return 'typeName';
    }
    if (st.cmd) {
      if (stream.match('>>')) { st.cmd = false; return 'bracket'; }
      if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return 'string';
      if (stream.match(/^\$[\p{L}\p{N}_]+/u)) return 'variableName';
      if (stream.match(/^(if|elseif|else|endif|set|declare|jump|detour|return|once|endonce|to|as|and|or|not)\b/)) return 'controlKeyword';
      stream.next(); return 'keyword';
    }
    if (st.expr) {
      if (stream.match('}')) { st.expr = 0; return 'bracket'; }
      if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return 'string';
      stream.next(); return 'variableName';
    }
    if (stream.match(/^\/\/.*/)) return 'comment';
    if (stream.match('<<')) { st.cmd = true; return 'bracket'; }
    if (stream.match('{')) { st.expr = 1; return 'bracket'; }
    if (stream.match(/^\\./)) return 'escape';
    if (stream.match(/^#[^\s#$<]+/)) return 'meta';
    if (stream.match(/^\[[^\]]*\]/)) return 'labelName';
    stream.next();
    return null;
  },
});

// 색은 모두 CSS 변수라서 밝은·어두운 화면이 함께 바뀐다(styles.css 의 --syn-*)
const yarnStyle = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--syn-keyword)' },
  { tag: t.controlKeyword, color: 'var(--syn-control)', fontWeight: '600' },
  { tag: t.bracket, color: 'var(--syn-keyword)' },
  { tag: t.variableName, color: 'var(--syn-var)' },
  { tag: t.string, color: 'var(--syn-string)' },
  { tag: t.comment, color: 'var(--syn-comment)' },
  { tag: t.meta, color: 'var(--syn-meta)' },
  { tag: t.typeName, color: 'var(--syn-speaker)', fontWeight: '700' },
  { tag: t.operator, color: 'var(--syn-control)', fontWeight: '700' },
  { tag: t.heading, color: 'var(--syn-heading)', fontWeight: '700' },
  { tag: t.propertyName, color: 'var(--syn-prop)' },
  { tag: t.escape, color: 'var(--text-3)' },
  { tag: t.labelName, color: 'var(--syn-label)', textDecoration: 'underline dotted' },
]);

const studioTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'var(--surface)' },
  '.cm-content': { padding: '20px 0 45vh', caretColor: 'var(--text)' },
  '.cm-line': { padding: '0 28px 0 12px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)', borderLeftWidth: '2px' },
  '.cm-selectionBackground': { backgroundColor: 'var(--selection-blur)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'var(--selection)' },
  '.cm-activeLine': { backgroundColor: 'var(--active-line)' },
  '.cm-gutters': { backgroundColor: 'var(--surface)', color: 'var(--text-4)', border: 'none' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-2)' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 14px', fontSize: '12px' },
  '.cm-selectionMatch': { backgroundColor: 'var(--match)' },
  '.cm-searchMatch': { backgroundColor: 'var(--match)', outline: '1px solid var(--warning)' },
  '.cm-tooltip': { backgroundColor: 'var(--surface-raised)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '6px', boxShadow: 'var(--shadow-md)' },
  '.cm-diagnostic': { padding: '6px 10px', fontFamily: 'var(--font-ui)', fontSize: '13px' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--danger)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--warning)' },
  '.cm-diagnostic-info': { borderLeftColor: 'var(--text-3)' },
  '.cm-panels': { backgroundColor: 'var(--surface-2)', color: 'var(--text)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-panel input, .cm-panel button': { fontFamily: 'var(--font-ui)' },
});

function reportCursor(v: EditorView) {
  const pos = v.state.selection.main.head;
  const ln = v.state.doc.lineAt(pos);
  setCursor({ line: ln.number, col: pos - ln.from + 1 });
}

export interface EditorProps {
  value: string;
  kind: 'yarn' | 'text';
  diagnostics: Diagnostic[];
  onChange: (v: string) => void;
  onSave: () => void;
  /** 바뀔 때마다 그 줄로 이동 */
  jump?: { line: number; nonce: number };
  docKey: string;
  /** 바깥에서 붙이는 확장(줄 메모 표시 등). 바뀌면 다시 끼운다 */
  extra?: Extension;
  /** .yarn 자동 완성·삽입 단추에 쓰는 프로젝트 정보 */
  assist?: AssistContext;
  /** 읽기 전용(블록 편집기 옆 원고 패널) */
  readOnly?: boolean;
  /** 이 줄들(포함)을 강조하고 보이게 한다(블록 편집기에서 고른 블록) */
  highlight?: { from: number; to: number };
  /** 사람이 커서를 옮긴 줄(블록 고르기 연동) */
  onCursorLine?: (line: number) => void;
  /** 상태 표시줄에 커서 위치를 알릴지(기본 예) */
  reportsCursor?: boolean;
  /** 위쪽 삽입 단추 막대(기본 예) */
  toolbar?: boolean;
}

/** 고른 블록 줄 강조 */
function highlightExt(h: { from: number; to: number } | undefined): Extension {
  if (!h) return [];
  return EditorView.decorations.of((v) => {
    const b = new RangeSetBuilder<Decoration>();
    const doc = v.state.doc;
    const from = Math.max(1, h.from); const to = Math.min(doc.lines, h.to);
    for (let n = from; n <= to; n++) {
      const cls = `cm-bk-hl${n === from ? ' first' : ''}${n === to ? ' last' : ''}`;
      b.add(doc.line(n).from, doc.line(n).from, Decoration.line({ class: cls }));
    }
    return b.finish();
  });
}

/** 바뀐 곳만 바꾸는 변경(앞뒤 같은 부분은 두어 스크롤·커서·메모 표시가 흔들리지 않게) */
function minimalChange(a: string, b: string) {
  let p = 0;
  const n = Math.min(a.length, b.length);
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) };
}

export function Editor({ value, kind, diagnostics, onChange, onSave, jump, docKey, extra, assist, readOnly = false, highlight, onCursorLine, reportsCursor = true, toolbar = true }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const cbs = useRef({ onChange, onSave, onCursorLine, reportsCursor });
  cbs.current = { onChange, onSave, onCursorLine, reportsCursor };
  const lang = useRef(new Compartment());
  const extraSlot = useRef(new Compartment());
  const roSlot = useRef(new Compartment());
  const hlSlot = useRef(new Compartment());
  /** 바깥 값으로 맞추는 중(이때 생긴 변경은 onChange 로 돌려보내지 않는다) */
  const syncing = useRef(false);
  const assistRef = useRef(assist ?? EMPTY_CONTEXT);
  assistRef.current = assist ?? EMPTY_CONTEXT;
  const getAssist = useRef(() => assistRef.current).current;

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(), history(), drawSelection(), highlightActiveLine(), highlightActiveLineGutter(), studioTheme, highlightSelectionMatches(), lintGutter(),
          EditorView.lineWrapping,
          keymap.of([
            { key: 'Mod-s', preventDefault: true, run: () => { cbs.current.onSave(); return true; } },
            indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap,
          ]),
          lang.current.of(kind === 'yarn' ? [yarnLang, syntaxHighlighting(yarnStyle)] : []),
          extraSlot.current.of(extra ?? []),
          roSlot.current.of(EditorState.readOnly.of(readOnly)),
          hlSlot.current.of(highlightExt(highlight)),
          kind === 'yarn' ? assistExtensions(getAssist) : [],
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !syncing.current) cbs.current.onChange(u.state.doc.toString());
            if ((u.docChanged || u.selectionSet) && cbs.current.reportsCursor) reportCursor(u.view);
            // 사람이 누르거나 화살표로 옮긴 커서만(바깥 값 맞추기는 빼고)
            if (u.selectionSet && !syncing.current && u.view.hasFocus && cbs.current.onCursorLine) {
              cbs.current.onCursorLine(u.state.doc.lineAt(u.state.selection.main.head).number);
            }
          }),
        ],
      }),
    });
    view.current = v;
    if (reportsCursor) reportCursor(v);
    return () => { v.destroy(); if (cbs.current.reportsCursor) setCursor(undefined); };
    // 문서가 바뀌면(다른 파일) 편집기를 새로 만든다: 되돌리기 기록이 섞이지 않게
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  // 바깥에서 내용이 바뀐 경우(다시 불러오기)
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) {
      syncing.current = true;
      try { v.dispatch({ changes: minimalChange(v.state.doc.toString(), value) }); } finally { syncing.current = false; }
    }
  }, [value]);

  useEffect(() => {
    view.current?.dispatch({ effects: roSlot.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  // 고른 블록 강조: 줄이 안 보이면 보이게(이 편집기에 커서가 있을 때는 사람이 옮기는 중이니 그대로)
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.dispatch({ effects: hlSlot.current.reconfigure(highlightExt(highlight)) });
    if (!highlight || v.hasFocus) return;
    const n = Math.min(Math.max(highlight.from, 1), v.state.doc.lines);
    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.line(n).from, { y: 'center' }) });
  }, [highlight?.from, highlight?.to, value]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const doc = v.state.doc;
    const ds: CmDiagnostic[] = diagnostics
      .filter((d) => d.line >= 1 && d.line <= doc.lines)
      .map((d) => {
        const ln = doc.line(d.line);
        return { from: ln.from, to: Math.max(ln.from, ln.to), severity: d.severity, message: d.message, actions: kind === 'yarn' ? quickFixes(d, getAssist) : undefined };
      });
    v.dispatch(setDiagnostics(v.state, ds));
  }, [diagnostics, value]);

  useEffect(() => {
    view.current?.dispatch({ effects: extraSlot.current.reconfigure(extra ?? []) });
  }, [extra]);

  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const n = Math.min(Math.max(jump.line, 1), v.state.doc.lines);
    const ln = v.state.doc.line(n);
    v.dispatch({ selection: { anchor: ln.from }, effects: EditorView.scrollIntoView(ln.from, { y: 'start', yMargin: 60 }) });
    v.focus();
  }, [jump?.nonce]);

  return (
    <div className="assist-col">
      {kind === 'yarn' && toolbar && !readOnly && <AssistToolbar getView={() => view.current} ctx={assist ?? EMPTY_CONTEXT} />}
      <div className="editor" ref={host} />
    </div>
  );
}
