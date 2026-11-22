// 내보내기 설정. 화면(web)과 서버·명령줄이 함께 쓴다(노드 모듈을 가져오지 않는 순수 타입).

export type ExportFormat = 'xlsx' | 'html' | 'docx' | 'pdf';
export const EXPORT_FORMATS: ExportFormat[] = ['xlsx', 'html', 'docx', 'pdf'];

export interface ExportOptions {
  /** 이 파일들만(프로젝트 기준 상대 경로). 비우면 전체 */
  files?: string[];
  /** 이 노드들만. 비우면 전체 */
  nodes?: string[];
  /** // 주석도 넣기 (기본 아니오) */
  includeComments?: boolean;
  /** "(임시 자리)" 같은 임시 줄도 넣기 (기본 예, 눈에 띄게 칠한다) */
  includePlaceholders?: boolean;
  /** 대본: 표지 넣기 (기본 예) */
  titlePage?: boolean;
  /** 대본: 쪽 나누기 (기본 파일마다) */
  pageBreak?: 'node' | 'file' | 'none';
  /** 대본: #태그(줄 ID 등) 보이기 (기본 아니오) */
  showTags?: boolean;
  /** 대사표: ID(#line:) 없는 대사·선택지 줄에 고정 ID 를 붙여 원고에 저장한 뒤 내보내기 */
  lineIds?: boolean;
  /** 표지 날짜 (기본 오늘). ISO 문자열 */
  date?: string;
}

export interface ExportInfo {
  /** PDF 를 만들 수 있는 브라우저(Chrome·Edge) 경로. 없으면 null */
  browser: string | null;
  /** 프로젝트 안 내보내기 폴더 (story-studio.json 의 "내보내기") */
  folder: string;
}
