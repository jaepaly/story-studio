// AI 연결의 약속(서버 ↔ 화면). 화면(web)에서도 가져다 쓰므로 node 전용 모듈을 쓰지 않는다.
//
// 세 가지 방식
// - 제안 받기(suggest): AI 는 도구 없이 읽기만 하고 메모마다 후보 줄 2~3개를 돌려준다. 원고는 사용자가 고른 것만 앱이 바꾼다.
// - 맡기기(task): 큰 수정(분기 추가 등). 보내기 직전 판을 저장하고, AI 가 프로젝트 안 파일을 직접 고친다.
// - 이어 하기(handoff): Orca 탭(없으면 Windows 터미널)에 에이전트를 띄워 길게 주고받는다.

export type AgentId = 'claude' | 'codex';

export interface AgentStatus {
  id: AgentId;
  installed: boolean;
  version?: string;
  /** 앱이 쓰는 옵션을 이 판이 지원하는지. false 면 복사 방식으로 넘어간다 */
  usable: boolean;
  problem?: string;
}

export interface AiStatus {
  agents: AgentStatus[];
  /** Orca 명령줄(orca agent launch)을 쓸 수 있는지 */
  orca: { installed: boolean; version?: string };
}

/** 메모 하나에 대해 AI 가 돌려준 후보 */
export interface Candidate {
  /** 바꿀 줄 전체. 대사면 "화자: 대사" 모양 그대로(#line: 태그 등 줄 끝 태그는 앱이 원래 줄에서 옮겨 붙인다) */
  text: string;
  /** 왜 이렇게 바꿨는지 한 줄 */
  why: string;
  /** 앱이 미리 돌린 점검 결과(금지 표현, Yarn 함정 문자 등). 비면 문제 없음 */
  warnings: string[];
}

export interface Suggestion {
  noteId: string;
  file: string;
  /** 보낼 때의 줄 번호(1부터)와 그 줄 글. 고를 때 이 글이 그대로인지 확인한다 */
  line: number;
  original: string;
  candidates: Candidate[];
  /** AI 가 후보를 내지 않고 남긴 말(예: "이 줄은 그대로가 낫다") */
  comment?: string;
}

export type JobKind = 'suggest' | 'task';
export type JobState = 'running' | 'done' | 'failed' | 'cancelled';

/** 진행 패널에 한 줄씩 보이는 일 */
export interface JobEvent {
  at: string; // ISO
  /** info: 정리된 진행("scene1.yarn 읽는 중"), raw: 펼쳐 보기용 원문, error */
  level: 'info' | 'raw' | 'error';
  text: string;
}

export interface TaskResult {
  /** 보내기 직전에 저장한 판 */
  versionId: string;
  changedFiles: string[];
  /** 메모가 없는 줄이나 메모와 상관없는 파일이 바뀐 곳 */
  outsideNotes: { file: string; line: number; text: string }[];
  /** AI 가 메모마다 남긴 답(서버가 메모에 '에이전트' 답으로 달고 반영됨으로 바꾼다) */
  replies: { noteId: string; text: string }[];
}

export interface Job {
  id: string;
  kind: JobKind;
  agent: AgentId;
  root: string;
  noteIds: string[];
  state: JobState;
  startedAt: string;
  endedAt?: string;
  /** 같은 대화를 이어 갈 때 쓰는 세션 id (claude: session_id, codex: thread id) */
  sessionId?: string;
  events: JobEvent[];
  suggestions?: Suggestion[];
  task?: TaskResult;
  error?: string;
}

// ---- 요청 모양 ----
export interface SuggestRequest { root: string; agent: AgentId; noteIds: string[]; /** "더 짧게" 같은 덧붙임 */ extra?: string; /** 앞 작업을 이어서 물을 때 */ resumeJob?: string }
export interface TaskRequest { root: string; agent: AgentId; noteIds: string[]; extra?: string; resumeJob?: string }
export interface ApplyRequest {
  root: string;
  noteId: string;
  file: string;
  line: number;
  /** 보낼 때의 줄 글. 지금 줄이 이것과 다르면 409 */
  original: string;
  /** 넣을 줄(사용자가 손본 것일 수 있음) */
  text: string;
}
export interface RevertRequest { root: string; versionId: string; file: string; /** 비우면 파일 전체 */ node?: string }
export interface HandoffRequest {
  root: string; agent: AgentId; noteIds: string[]; /** 이어 받을 앞 작업 */ fromJob?: string;
  /** 이 폴더가 Orca 에 등록돼 있지 않을 때: 'yes' 등록하고 Orca 로, 'no' Orca 를 건너뛰고 터미널로. 비우면 서버가 428 { needsRegister: true } 로 묻는다 */
  orcaRegister?: 'yes' | 'no';
}
export interface HandoffResult { via: 'orca' | 'terminal'; detail: string; /** 붙여 넣기용으로도 돌려준다 */ prompt: string }

// ---- API (모두 X-Story-Studio: 1 헤더) ----
// GET  /api/ai/status                      → AiStatus
// POST /api/ai/suggest   SuggestRequest    → { job: string }
// POST /api/ai/task      TaskRequest       → { job: string }
// GET  /api/ai/job?id=   (?since=n: events 를 n 번째부터)   → Job
// GET  /api/ai/stream?id=  SSE. data: JobEvent, 끝나면 event: end, data: Job
// POST /api/ai/cancel    { id }            → Job
// POST /api/ai/apply     ApplyRequest      → { hash: string }  (파일 저장 + 메모에 '사용자' 답 "후보로 고침: …" + 반영됨)
// POST /api/ai/revert    RevertRequest     → { files: string[] }
// POST /api/ai/handoff   HandoffRequest    → HandoffResult
// POST /api/ai/prompt    { root, noteIds } → { prompt: string }   (복사 단추용. AI 없이 지시문만)
