// 자동 완성·삽입 단추가 쓰는 프로젝트 정보(화자, 노드, 명령, 변수, 태그)를 모은다.
// 열려 있는 파일은 저장 안 한 편집까지, 나머지는 디스크의 글을 읽어 쓴다.
import { useEffect, useMemo, useState } from 'react';
import { api, q, type FileData, type ProjectData } from '../api';
import { parseYarn, walk } from '../../../src/yarn/parse';

/** Yarn Spinner 에 기본으로 있는 명령(게임에 따로 만들지 않아도 됨) */
export const BUILTIN_COMMANDS = ['wait', 'stop'] as const;

export interface SpeakerInfo { name: string; card: boolean; desc?: string }

export interface AssistContext {
  /** 인물 카드(이름·별칭) 먼저, 그다음 대사에 이미 나온 화자 */
  speakers: SpeakerInfo[];
  nodes: string[];
  /** story-studio.json 의 "명령" (기본 명령 제외) */
  commands: string[];
  /** 선언·대입된 변수와 "게임변수" ($ 포함) */
  variables: string[];
  /** story-studio.json 의 "태그" 머리말 */
  tagPrefixes: string[];
}

export const EMPTY_CONTEXT: AssistContext = { speakers: [], nodes: [], commands: [], variables: [], tagPrefixes: [] };

type BufferLike = { path: string; content: string };

export function useAssistContext(root: string, data: ProjectData | undefined, buffers: Record<string, BufferLike>): AssistContext {
  const [disk, setDisk] = useState<Record<string, string>>({});

  // 열지 않은 대사 파일 글 (프로젝트를 다시 불러올 때마다 새로)
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    (async () => {
      const out: Record<string, string> = {};
      await Promise.all(data.files.map(async (f) => {
        try { out[f.path] = (await api<FileData>('GET', `/api/file?${q({ root, path: f.path })}`)).content; } catch { /* 읽지 못한 파일은 건너뜀 */ }
      }));
      if (!cancelled) setDisk(out);
    })();
    return () => { cancelled = true; };
  }, [root, data]);

  const yarnTexts = useMemo(() => {
    const m: Record<string, string> = { ...disk };
    for (const b of Object.values(buffers)) if (b.path.endsWith('.yarn')) m[b.path] = b.content;
    return m;
  }, [disk, buffers]);

  return useMemo(() => {
    if (!data) return EMPTY_CONTEXT;
    const nodes = new Set<string>(data.nodes.map((n) => n.title));
    const vars = new Set<string>(data.config.게임변수 ?? []);
    const used = new Map<string, number>();
    for (const [path, text] of Object.entries(yarnTexts)) {
      const f = parseYarn(text, path);
      for (const n of f.nodes) {
        if (!n.title.startsWith('(')) nodes.add(n.title);
        walk(n.body, (s) => {
          if (s.kind === 'declare' || s.kind === 'set') vars.add(s.variable);
          if ((s.kind === 'line' || s.kind === 'option' || s.kind === 'lineGroup') && s.speaker && !s.speaker.includes('{')) {
            used.set(s.speaker, (used.get(s.speaker) ?? 0) + 1);
          }
        });
      }
    }
    const speakers: SpeakerInfo[] = [];
    const seen = new Set<string>();
    for (const c of data.characters) {
      for (const name of [c.이름, ...c.별칭]) {
        if (seen.has(name)) continue;
        seen.add(name);
        speakers.push({ name, card: true, desc: name === c.이름 ? c.설명 : `${c.이름}의 별칭` });
      }
    }
    for (const [name] of [...used].sort((a, b) => b[1] - a[1])) {
      if (!seen.has(name)) { seen.add(name); speakers.push({ name, card: false }); }
    }
    return {
      speakers,
      nodes: [...nodes].sort((a, b) => a.localeCompare(b)),
      commands: [...(data.config.명령 ?? [])],
      variables: [...vars].sort((a, b) => a.localeCompare(b)),
      tagPrefixes: [...(data.config.태그 ?? [])],
    };
  }, [data, yarnTexts]);
}
