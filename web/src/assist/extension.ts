// 편집기에 붙이는 도움 기능 묶음: 자동 완성, 커서 줄 설명, 4칸 들여쓰기.
import { indentUnit } from '@codemirror/language';
import { completionExtension } from './completions';
import { lineHelp } from './cursorHelp';
import type { AssistContext } from './context';

export function assistExtensions(getCtx: () => AssistContext) {
  return [completionExtension(getCtx), lineHelp, indentUnit.of('    ')];
}

export { quickFixes } from './fixes';
export type { AssistContext } from './context';
