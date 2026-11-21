// 명령줄 '메모': 에이전트가 열린 메모를 읽고, 답을 달고, 반영됨으로 바꾼다.
//   메모 [--모두] [--json]       열린 메모 보기 (--모두: 반영됨·닫힘까지)
//   메모 답 <id> "<글>"          답 달기 (쓴 사람: 에이전트)
//   메모 반영 <id> ["<글>"]      반영됨으로 바꾸기 (글을 주면 답도 함께)
//   메모 닫기 <id> / 메모 열기 <id>

import type { ProjectConfig } from './project.js';
import { ANCHOR_LABEL } from './notes.js';
import { applyNoteOp, NotesError, readNotes, type NoteView } from './notesStore.js';

const SUB_ALIAS: Record<string, string> = {
  reply: '답', done: '반영', close: '닫기', reopen: '열기', list: '목록',
};

type Out = (s: string) => void;

export function runNotesCommand(root: string, config: ProjectConfig, args: string[], out: Out = console.log, err: Out = console.error): number {
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const rest = args.filter((a) => !a.startsWith('--'));
  const sub = SUB_ALIAS[rest[0] ?? ''] ?? rest[0] ?? '목록';
  try {
    switch (sub) {
      case '목록': {
        const all = flags.has('--모두') || flags.has('--all');
        const data = readNotes(root, config);
        for (const e of data.errors) err(`${data.path}:${e.line}  [오류] ${e.message}`);
        const shown = data.notes.filter((n) => all || n.status === '열림');
        if (flags.has('--json')) { out(JSON.stringify(shown, null, 2)); return data.errors.length ? 2 : 0; }
        const open = data.notes.filter((n) => n.status === '열림').length;
        const done = data.notes.filter((n) => n.status === '반영됨').length;
        out(`${all ? '메모' : '열린 메모'} ${shown.length}개 · ${data.path}${all ? '' : ` (반영됨 ${done}, 전체 ${data.notes.length})`}`);
        for (const n of shown) out('\n' + formatNote(n));
        if (!all && open) out(`\n고친 뒤: story-studio 메모 반영 <id> "무엇을 바꿨는지"  (답만 달기: 메모 답 <id> "글")`);
        return data.errors.length ? 2 : 0;
      }
      case '답': case '반영': case '닫기': case '열기': {
        const id = rest[1];
        const text = rest.slice(2).join(' ').trim();
        if (!id) { err(`id 가 없습니다. 예: story-studio 메모 ${sub} m7k2q${sub === '답' ? ' "바꾼 내용"' : ''}`); return 1; }
        if (sub === '답' && !text) { err('답 내용이 없습니다. 예: story-studio 메모 답 m7k2q "어투를 반말로 바꿈"'); return 1; }
        let r = text && sub !== '닫기' && sub !== '열기' ? applyNoteOp(root, config, { op: 'reply', id, text, author: '에이전트' }) : undefined;
        const realId = r?.id ?? id;
        if (sub !== '답') {
          const status = sub === '반영' ? '반영됨' : sub === '닫기' ? '닫힘' : '열림';
          r = applyNoteOp(root, config, { op: 'status', id: realId, status });
        }
        const n = r!.notes.find((x) => x.id === r!.id)!;
        out(`${n.id} ${sub === '답' ? '답을 달았습니다' : `상태 → ${n.status}`} · ${n.file}:${n.resolved.line}`);
        return 0;
      }
      default:
        err(`모르는 메모 명령: ${rest[0]}\n  메모 [--모두] [--json] | 메모 답 <id> "<글>" | 메모 반영 <id> ["<글>"] | 메모 닫기 <id> | 메모 열기 <id>`);
        return 1;
    }
  } catch (e) {
    if (e instanceof NotesError) { err(e.message); return 1; }
    throw e;
  }
}

/** 에이전트가 읽기 좋은 짧은 모양: 첫 줄에 id·파일:줄·노드, 그 아래 지금 줄 글과 메모 */
export function formatNote(n: NoteView): string {
  const r = n.resolved;
  const out = [`[${n.id}] ${n.file}:${r.line}${n.node ? `  노드 ${n.node}` : ''}${n.status !== '열림' ? `  (${n.status})` : ''}`];
  if (r.missingFile) out.push('  (파일이 없습니다)');
  else out.push(`  줄: ${r.current ?? '(빈 줄)'}`);
  if (r.state === 'changed') out.push(`  메모 붙일 때 줄: ${n.anchor}`);
  if (r.state === 'lost') out.push(`  ${ANCHOR_LABEL.lost}: 메모 붙일 때 줄 "${n.anchor}" 을 찾지 못해 가까운 줄을 보였습니다`);
  const [first, ...more] = n.text.split('\n');
  out.push(`  메모: ${first}`);
  for (const m of more) out.push(`        ${m}`);
  for (const rep of n.replies) out.push(`  답(${rep.author ?? '?'} ${rep.at}): ${rep.text.replace(/\n/gu, ' / ')}`);
  return out.join('\n');
}
