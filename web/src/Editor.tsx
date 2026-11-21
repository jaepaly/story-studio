// CodeMirror 편집기. Yarn 문법 색칠, 점검 결과 밑줄, Ctrl+S 저장.
import { useEffect, useRef } from 'react';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { setDiagnostics, lintGutter, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';
import type { Diagnostic } from '../../src/yarn/ast';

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

const yarnStyle = HighlightStyle.define([
  { tag: t.keyword, color: '#8a5a00' },
  { tag: t.controlKeyword, color: '#7a2fb5', fontWeight: '600' },
  { tag: t.bracket, color: '#8a5a00' },
  { tag: t.variableName, color: '#0b6e99' },
  { tag: t.string, color: '#2e7d32' },
  { tag: t.comment, color: '#8b8b8b', fontStyle: 'italic' },
  { tag: t.meta, color: '#b0457a' },
  { tag: t.typeName, color: '#c0392b', fontWeight: '700' },
  { tag: t.operator, color: '#7a2fb5', fontWeight: '700' },
  { tag: t.heading, color: '#1d4ed8', fontWeight: '700' },
  { tag: t.propertyName, color: '#5b6b7b' },
  { tag: t.escape, color: '#999' },
  { tag: t.labelName, color: '#a0522d', textDecoration: 'underline dotted' },
]);

export interface EditorProps {
  value: string;
  kind: 'yarn' | 'text';
  diagnostics: Diagnostic[];
  onChange: (v: string) => void;
  onSave: () => void;
  /** 바뀔 때마다 그 줄로 이동 */
  jump?: { line: number; nonce: number };
  docKey: string;
}

export function Editor({ value, kind, diagnostics, onChange, onSave, jump, docKey }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const cbs = useRef({ onChange, onSave });
  cbs.current = { onChange, onSave };
  const lang = useRef(new Compartment());

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(), history(), drawSelection(), highlightActiveLine(), highlightSelectionMatches(), lintGutter(),
          EditorView.lineWrapping,
          keymap.of([
            { key: 'Mod-s', preventDefault: true, run: () => { cbs.current.onSave(); return true; } },
            indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap,
          ]),
          lang.current.of(kind === 'yarn' ? [yarnLang, syntaxHighlighting(yarnStyle)] : []),
          EditorView.updateListener.of((u) => { if (u.docChanged) cbs.current.onChange(u.state.doc.toString()); }),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
    // 문서가 바뀌면(다른 파일) 편집기를 새로 만든다: 되돌리기 기록이 섞이지 않게
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  // 바깥에서 내용이 바뀐 경우(다시 불러오기)
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const doc = v.state.doc;
    const ds: CmDiagnostic[] = diagnostics
      .filter((d) => d.line >= 1 && d.line <= doc.lines)
      .map((d) => {
        const ln = doc.line(d.line);
        return { from: ln.from, to: Math.max(ln.from, ln.to), severity: d.severity, message: d.message };
      });
    v.dispatch(setDiagnostics(v.state, ds));
  }, [diagnostics, value]);

  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const n = Math.min(Math.max(jump.line, 1), v.state.doc.lines);
    const ln = v.state.doc.line(n);
    v.dispatch({ selection: { anchor: ln.from }, effects: EditorView.scrollIntoView(ln.from, { y: 'start', yMargin: 60 }) });
    v.focus();
  }, [jump?.nonce]);

  return <div className="editor" ref={host} />;
}
