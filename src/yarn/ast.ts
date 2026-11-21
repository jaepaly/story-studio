// Yarn Spinner 스크립트를 읽은 결과의 모양.
// 공식 문법(YarnSpinnerParser.g4)의 문장 종류를 따르되, 집필 도구에 필요한 만큼만 담는다.

export type Severity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  severity: Severity;
  /** 점검 종류. 화면에서 걸러 보기용 (예: 'syntax', 'jump', 'speaker') */
  code: string;
  message: string;
  file: string;
  /** 1부터 센다 */
  line: number;
  node?: string;
}

export interface LineText {
  /** 줄 원문(앞뒤 공백 제거, 주석 제거) */
  raw: string;
  /** "이름: 대사" 의 이름. 없으면 undefined */
  speaker?: string;
  /** 화자를 뺀 대사(표현식은 {…} 그대로) */
  text: string;
  /** 대사 안 {…} 표현식들 */
  expressions: string[];
  /** 줄 끝 #태그 (# 제외) */
  tags: string[];
  /** 줄 끝 <<if …>> 조건 */
  condition?: string;
}

interface Base {
  /** 1부터 센다 */
  line: number;
}

export interface LineStmt extends Base, LineText { kind: 'line' }
export interface OptionStmt extends Base, LineText { kind: 'option'; body: Stmt[]; /** 빈 줄이나 다른 문장 뒤에서 새 선택지 묶음이 시작됨 */ newGroup: boolean }
export interface LineGroupStmt extends Base, LineText { kind: 'lineGroup'; body: Stmt[]; newGroup: boolean }
export interface CommandStmt extends Base { kind: 'command'; name: string; args: string; raw: string; tags: string[] }
export interface IfClause { line: number; condition?: string; body: Stmt[] }
export interface IfStmt extends Base { kind: 'if'; clauses: IfClause[] }
export interface OnceStmt extends Base { kind: 'once'; condition?: string; body: Stmt[]; elseBody: Stmt[] }
export interface SetStmt extends Base { kind: 'set'; variable: string; op: string; expression: string }
export interface DeclareStmt extends Base { kind: 'declare'; variable: string; expression: string; type?: string }
export interface JumpStmt extends Base { kind: 'jump'; detour: boolean; target?: string; expression?: string }
export interface ReturnStmt extends Base { kind: 'return' }
export interface EnumStmt extends Base { kind: 'enum'; name: string; cases: string[] }

export type Stmt =
  | LineStmt | OptionStmt | LineGroupStmt | CommandStmt | IfStmt | OnceStmt
  | SetStmt | DeclareStmt | JumpStmt | ReturnStmt | EnumStmt;

export interface YarnNode {
  title: string;
  /** title 외 머리글 (tags, when, position 등) */
  headers: { key: string; value: string; line: number }[];
  /** title: 줄 */
  line: number;
  /** --- 다음 줄 */
  bodyStart: number;
  /** === 줄 */
  endLine: number;
  /** --- 와 === 사이 원문 줄 (변경 비교용) */
  bodyLines: string[];
  body: Stmt[];
}

export interface YarnFile {
  path: string;
  fileTags: string[];
  nodes: YarnNode[];
  diagnostics: Diagnostic[];
}
