// '복사' 단추가 서버에서 지시문을 받지 못할 때 화면에서 바로 만드는 지시문.
// 서버(POST /api/ai/prompt)가 늘 먼저이고, 이것은 서버가 없거나 오래된 판일 때만 쓴다.
import type { NoteView } from '../notes/useNotes';

export function localPrompt(root: string, notes: NoteView[]): string {
  const items = notes.map((n, i) => [
    `${i + 1}. ${n.file}:${n.resolved.line}${n.node ? ` · 노드 ${n.node}` : ''} · id ${n.id}`,
    `   지금 줄: ${n.resolved.current ?? n.anchor}`,
    `   메모: ${n.text.replace(/\n+/gu, ' / ')}`,
  ].join('\n'));
  return [
    `Story Studio 프로젝트(${root})의 줄 메모 ${notes.length}개를 반영해 주세요.`,
    '',
    ...items,
    '',
    '- 대사는 작가가 정합니다. 메모가 가리키는 줄만 고치고, 다른 줄은 건드리지 마세요.',
    '- 줄 끝 #line: 태그는 그대로 두세요.',
    `- 고친 메모마다 \`node bin/story-studio.mjs 메모 "${root}" 반영 <id> "무엇을 바꿨는지"\` 를 실행하세요.`,
    `- 고치지 않기로 했으면 \`메모 답 <id> "이유"\` 만 달아 주세요.`,
  ].join('\n');
}
