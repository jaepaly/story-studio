// 줄 메모 상태: 서버에서 불러오기, 바깥(에이전트)에서 바뀌면 다시 불러오기, 동작 보내기.
// 저장하지 않은 편집이 있는 파일은 그 편집 내용으로 줄을 다시 찾아서, 표시가 지금 화면과 맞게 한다.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, q, watchProject } from '../api';
import { nodeAt, nodeRanges, resolveAnchor, type NoteAuthor, type NoteStatus } from '../../../src/notes';
import type { NotesData, NoteOp, NoteView } from '../../../src/notesStore';

export type { NoteView, NotesData };

export interface NoteDraft { file: string; line: number; node?: string; anchor: string }

/** 화면 한 줄에 붙은 메모 표시 */
export interface LineMark { line: number; ids: string[]; status: NoteStatus }

type Notify = (n: { kind: 'error' | 'ok'; text: string }) => void;

export function useNotes(root: string, buffers: Record<string, { content: string }>, notify: Notify) {
  const [data, setData] = useState<NotesData>();
  const [draft, setDraft] = useState<NoteDraft>();
  const [focusId, setFocusId] = useState<string>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api<NotesData>('GET', `/api/notes?${q({ root })}`)); }
    catch (e) { notify({ kind: 'error', text: `메모를 불러오지 못했습니다: ${(e as Error).message}` }); }
  }, [root, notify]);
  useEffect(() => { load(); }, [load]);
  // 메모 파일(에이전트의 답)이나 대사 파일(줄 위치)이 바뀌면 다시 불러온다
  useEffect(() => watchProject(root, () => { load(); }), [root, load]);

  const send = useCallback(async (op: NoteOp): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await api<NotesData & { id: string }>('POST', '/api/notes', { root, ...op });
      setData(r);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.detail) setData(e.detail as NotesData);
      else load();
      notify({ kind: 'error', text: (e as Error).message });
      return false;
    } finally { setBusy(false); }
  }, [root, load, notify]);

  // 저장 안 한 편집이 있는 파일은 화면의 글로 다시 찾는다
  const notes: NoteView[] = useMemo(() => {
    if (!data) return [];
    const cache = new Map<string, ReturnType<typeof nodeRanges>>();
    return data.notes.map((n) => {
      const b = buffers[n.file];
      if (!b) return n;
      if (!cache.has(n.file)) cache.set(n.file, nodeRanges(b.content, n.file));
      return { ...n, resolved: resolveAnchor(n, b.content, cache.get(n.file)) };
    });
  }, [data, buffers]);

  /** 파일 한 줄에 메모를 달기 시작한다(오른쪽 패널에 입력 칸이 열린다) */
  const startNote = useCallback((file: string, line: number, content: string) => {
    const lines = content.split('\n');
    const n = Math.min(Math.max(line, 1), lines.length);
    setDraft({ file, line: n, node: nodeAt(nodeRanges(content, file), n), anchor: (lines[n - 1] ?? '').trim() });
    setFocusId(undefined);
  }, []);

  const add = useCallback(async (text: string, author: NoteAuthor = '사용자') => {
    if (!draft) return false;
    const ok = await send({ op: 'add', ...draft, text, author });
    if (ok) setDraft(undefined);
    return ok;
  }, [draft, send]);

  /** 파일별, 줄별 표시(닫힘은 빼고) */
  const marksFor = useCallback((file: string | undefined): LineMark[] => {
    if (!file) return [];
    const by = new Map<number, LineMark>();
    for (const n of notes) {
      if (n.file !== file || n.status === '닫힘' || n.resolved.missingFile) continue;
      const m = by.get(n.resolved.line) ?? { line: n.resolved.line, ids: [], status: n.status };
      m.ids.push(n.id);
      if (n.status === '열림') m.status = '열림';
      by.set(n.resolved.line, m);
    }
    return [...by.values()].sort((a, b) => a.line - b.line);
  }, [notes]);

  const counts = useMemo(() => {
    const c: Record<NoteStatus, number> = { 열림: 0, 반영됨: 0, 닫힘: 0 };
    for (const n of notes) c[n.status]++;
    return c;
  }, [notes]);

  return { data, notes, counts, draft, setDraft, startNote, add, send, busy, focusId, setFocusId, marksFor, reload: load };
}

export type NotesState = ReturnType<typeof useNotes>;
