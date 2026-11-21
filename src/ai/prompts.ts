// AI 에 보내는 한국어 지시문과 결과 모양(JSON 스키마).
// - 제안 받기: 도구 없이 읽기만, 메모마다 후보 2~3개
// - 맡기기: 프로젝트 파일을 직접 고치고 끝에 메모별 한 줄 보고
// - 복사용/이어 하기: 사람이 대화창(또는 Orca 탭)에 붙여 넣을 글

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuiltContext, NoteContext } from './context.js';
import type { Job } from './types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 이 도구의 명령줄 진입점(절대 경로) */
export const BIN_PATH = path.resolve(HERE, '..', '..', 'bin', 'story-studio.mjs');

// ---- 결과 모양 ----
// codex(--output-schema)는 모든 칸이 required 이고 additionalProperties:false 여야 해서 두 쪽 다 그렇게 맞춘다.
export const SUGGEST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['suggestions'],
  properties: {
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['noteId', 'candidates', 'comment'],
        properties: {
          noteId: { type: 'string' },
          candidates: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['text', 'why'],
              properties: { text: { type: 'string' }, why: { type: 'string' } },
            },
          },
          comment: { type: 'string', description: '후보 없이 남길 말. 없으면 빈 글' },
        },
      },
    },
  },
} as const;

export const TASK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['replies'],
  properties: {
    replies: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['noteId', 'text'],
        properties: { noteId: { type: 'string' }, text: { type: 'string' } },
      },
    },
  },
} as const;

// ---- 공통 규칙 ----
const YARN_RULES = `Yarn Spinner 대사 파일 규칙(어기면 게임에서 깨진다):
- 대사 줄은 "화자: 대사" 모양이다. 화자 이름과 콜론을 그대로 둔다. 선택지 줄 앞의 "-> " 도 그대로 둔다.
- 대사 안에 #, [ ], // 를 넣지 않는다. # 는 태그, [ ] 는 마크업, // 는 주석으로 읽힌다. 꼭 글자로 보여야 하면 \\# \\[ \\] 로 쓴다.
- {$변수} 같은 중괄호 표현식은 글자 하나 바꾸지 않고 그대로 둔다.
- <<명령>> 줄(<<jump>>, <<set>>, <<if>> 등)은 메모가 그것을 고치라고 하지 않는 한 건드리지 않는다.
- 줄 끝 "#line:..." 같은 태그는 쓰지 않는다. 앱이 원래 줄의 태그를 옮겨 붙인다.`;

function characterRules(ctx: BuiltContext): string {
  const lines: string[] = [];
  for (const c of new Set(ctx.items.map((i) => i.character).filter((c) => !!c))) {
    if (!c) continue;
    const bans = [...c.금지.map((w) => `"${w}"`), ...c.금지정규식.map((r) => `정규식 /${r}/`)];
    if (bans.length) lines.push(`- ${c.이름}: ${bans.join(', ')} 은 쓰지 않는다.`);
  }
  return lines.length ? `인물 금지 표현(인물 카드에 적힌 것):\n${lines.join('\n')}` : '';
}

function noteBlock(it: NoteContext): string {
  const n = it.note;
  const out = [`### 메모 ${n.id}`, `- 위치: ${it.file}:${it.line}${it.node ? ` · 노드 ${it.node}` : ''}${it.speaker ? ` · 화자 ${it.speaker}` : ''}`, `- 지금 줄: ${it.original || '(빈 줄)'}`];
  if (n.resolved.state === 'changed') out.push(`- 메모를 붙일 때 줄: ${n.anchor}`);
  out.push(`- 메모: ${n.text.replace(/\n/gu, '\n  ')}`);
  for (const r of n.replies) out.push(`- 답(${r.author ?? '?'} ${r.at}): ${r.text.replace(/\n/gu, ' / ')}`);
  return out.join('\n');
}

function contextBody(ctx: BuiltContext): string {
  const parts: string[] = [];
  parts.push('## 메모');
  for (const it of ctx.items) parts.push(noteBlock(it));
  parts.push('## 원문 (줄 번호| 줄. ▶ 표시가 메모가 붙은 줄)');
  for (const b of ctx.blocks) {
    parts.push(`### ${b.file}${b.node ? ` · 노드 ${b.node}` : ''}\n\`\`\`\n${b.numbered}\n\`\`\``);
  }
  if (ctx.cards.length) {
    parts.push('## 화자 인물 카드');
    for (const c of ctx.cards) parts.push(`### ${c.name} (${c.file})\n${c.text}`);
  }
  return parts.join('\n\n');
}

// ---- 제안 받기 ----
export function suggestSystemPrompt(): string {
  return `너는 게임 대사(Yarn Spinner) 집필을 돕는 편집자다. 작가가 줄마다 남긴 메모(수정 요청)를 읽고, 메모가 붙은 줄을 바꿀 후보를 낸다.
파일을 고치지 않는다. 고르는 것과 넣는 것은 작가와 앱이 한다.

할 일:
- 메모마다 후보 2~3개를 낸다. 후보는 메모가 붙은 그 한 줄 전체를 바꿀 글이다(여러 줄로 나누지 않는다).
- 후보끼리는 방향이 달라야 한다(같은 문장의 낱말만 바꾼 것 셋은 안 된다).
- why 에는 무엇을 왜 바꿨는지 한 줄로 쓴다.
- 앞뒤 대사의 흐름, 인물 카드의 말투를 맞춘다.
- 줄을 그대로 두는 편이 낫거나 메모가 한 줄 수정으로 안 되는 요청이면(분기 추가 등) candidates 를 비우고 comment 에 이유를 쓴다. 아니면 comment 는 빈 글.
- 답은 한국어로.

${YARN_RULES}`;
}

export function suggestUserPrompt(ctx: BuiltContext, extra?: string, resumed = false): string {
  const head = resumed
    ? '앞 대화에 이어서 묻는다. 아래는 지금 원고 기준으로 다시 읽은 메모와 원문이다.'
    : `프로젝트 "${ctx.project.config.이름}" 의 메모 ${ctx.items.length}개에 후보를 내 줘.`;
  const rules = characterRules(ctx);
  return [head, extra?.trim() ? `덧붙이는 요청: ${extra.trim()}` : '', rules, contextBody(ctx),
    `결과는 정해진 JSON 모양으로만 낸다. noteId 는 위 메모 id 그대로(${ctx.items.map((i) => i.note.id).join(', ')}).`]
    .filter(Boolean).join('\n\n');
}

// ---- 맡기기 ----
export function taskSystemPrompt(): string {
  return `너는 게임 대사(Yarn Spinner) 집필을 돕는 편집자다. 작가가 남긴 메모(수정 요청)대로 프로젝트 폴더 안 파일을 직접 고친다.
작업 폴더 밖 파일은 읽지도 고치지도 않는다.

지킬 것:
- 메모와 관계없는 줄은 고치지 않는다. 띄어쓰기·문장부호 다듬기도 하지 않는다.
- 메모 파일(메모.md 등)과 story-studio.json, .story-studio 폴더는 건드리지 않는다. 메모에 답을 다는 것은 앱이 한다.
- 원고는 UTF-8 이고 줄바꿈 모양(CRLF/LF)을 바꾸지 않는다.
- 이미 있는 줄 끝 태그(#line:...)는 그 줄에 그대로 둔다. 새 줄에는 태그를 붙이지 않는다.
- 새 노드를 만들면 "title: 이름" / "---" / 본문 / "===" 모양을 지키고, 넘어가는 <<jump 이름>> 의 이름과 맞춘다.
- 다 끝나면 메모마다 무엇을 바꿨는지(또는 왜 안 바꿨는지) 한 줄씩 보고한다.

${YARN_RULES.replace('- 줄 끝 "#line:..." 같은 태그는 쓰지 않는다. 앱이 원래 줄의 태그를 옮겨 붙인다.', '')}`.trim();
}

export function taskUserPrompt(ctx: BuiltContext, extra?: string, resumed = false): string {
  const head = resumed
    ? '앞 작업에 이어서 한다. 아래는 지금 원고 기준 메모와 원문이다.'
    : `프로젝트 "${ctx.project.config.이름}" 의 메모 ${ctx.items.length}개를 반영해 줘. 원문은 아래에 있지만, 고치기 전에 파일을 직접 읽어 지금 내용을 확인한다.`;
  const rules = characterRules(ctx);
  return [head, extra?.trim() ? `덧붙이는 요청: ${extra.trim()}` : '', rules, contextBody(ctx),
    `끝나면 정해진 JSON 모양({"replies":[{"noteId","text"}]})으로 메모마다 한 줄 보고한다. noteId: ${ctx.items.map((i) => i.note.id).join(', ')}.`]
    .filter(Boolean).join('\n\n');
}

// ---- 복사용 / 이어 하기 ----
function cliLine(root: string): string {
  return `node "${BIN_PATH}" 메모 "${root}"`;
}

export function copyPrompt(ctx: BuiltContext): string {
  const root = ctx.project.root;
  const rules = characterRules(ctx);
  return [
    `게임 대사(Yarn Spinner) 프로젝트 "${ctx.project.config.이름}" (폴더: ${root}) 에 남긴 메모 ${ctx.items.length}개를 반영해 줘.`,
    '메모와 관계없는 줄은 고치지 말고, 고치기 전에 파일을 직접 읽어 지금 내용을 확인해.',
    YARN_RULES.replace('- 줄 끝 "#line:..." 같은 태그는 쓰지 않는다. 앱이 원래 줄의 태그를 옮겨 붙인다.', '- 이미 있는 줄 끝 태그(#line:...)는 그 줄에 그대로 둔다. 새 줄에는 태그를 붙이지 않는다.'),
    rules,
    contextBody(ctx),
    `## 끝나면
메모마다 아래 명령으로 무엇을 바꿨는지 남겨 줘(메모가 '반영됨'으로 바뀐다). 고치지 않기로 했으면 "반영" 대신 "답" 으로 이유만 남긴다.
${ctx.items.map((i) => `${cliLine(root)} 반영 ${i.note.id} "무엇을 바꿨는지"`).join('\n')}
열린 메모 다시 보기: ${cliLine(root)}`,
  ].filter(Boolean).join('\n\n');
}

/** 이어 하기(Orca 탭·새 창). 앞 작업 세션을 넘길 방법이 없어 지금까지의 후보·결과를 글로 담는다 */
export function handoffPrompt(ctx: BuiltContext, from?: Job): string {
  const parts = [copyPrompt(ctx)];
  if (from) {
    const lines = [`## 앞서 앱에서 한 일 (${from.kind === 'suggest' ? '제안 받기' : '맡기기'}, ${from.agent}, ${from.state})`];
    for (const s of from.suggestions ?? []) {
      lines.push(`- 메모 ${s.noteId} (${s.file}:${s.line}) 원래 줄: ${s.original}`);
      s.candidates.forEach((c, i) => lines.push(`  후보 ${i + 1}: ${c.text}  — ${c.why}`));
      if (s.comment) lines.push(`  AI 의견: ${s.comment}`);
    }
    if (from.task) {
      lines.push(`- 보내기 전 판: ${from.task.versionId} (되돌릴 때 이 판을 쓴다)`);
      if (from.task.changedFiles.length) lines.push(`- 바뀐 파일: ${from.task.changedFiles.join(', ')}`);
      for (const r of from.task.replies) lines.push(`- 메모 ${r.noteId} 보고: ${r.text}`);
    }
    if (from.error) lines.push(`- 오류: ${from.error}`);
    lines.push('작가가 후보를 골라 넣은 메모에는 "후보로 고침: …" 답이 달려 있다. 위 메모의 답을 보고 이어서 진행해 줘.');
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}
