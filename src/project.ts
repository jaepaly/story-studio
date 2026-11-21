// 프로젝트 = story-studio.json 이 있는 폴더.
// 원본은 모두 그 폴더 안 파일(.yarn 대사, md 인물 카드)이고, 이 도구는 그것을 읽고 쓴다.

import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { parseYarn } from './yarn/parse.js';
import type { Diagnostic, YarnFile } from './yarn/ast.js';

export const CONFIG_NAME = 'story-studio.json';

export interface ProjectConfig {
  이름: string;
  /** .yarn 파일을 찾을 폴더들(프로젝트 기준 상대 경로) */
  대사: string[];
  /** 인물 카드(md) 폴더 */
  인물?: string;
  /** 플레이가 시작되는 노드. 비우면 '도달 못 하는 노드' 점검을 하지 않는다 */
  시작노드?: string[];
  /** 게임(C#) 쪽에 만들어 둔 명령 이름. 비우면 '모르는 명령' 점검을 하지 않는다 */
  명령?: string[];
  /** 게임이 값을 넣어 주는 변수($ 포함). 선언 없이 읽어도 경고하지 않는다 */
  게임변수?: string[];
  /** 대사 줄 끝에 써도 되는 태그 머리말 (예: "line:", "연출") */
  태그?: string[];
  /** 판(스냅숏) 보관 폴더 */
  판보관?: string;
  /** 줄 메모(수정 요청) 파일. 프로젝트와 함께 커밋한다 */
  메모?: string;
  /** AI 연결(src/ai). 모델: claude 모델(기본 sonnet), codex모델: codex 모델(비우면 codex 설정 그대로) */
  AI?: { 모델?: string; codex모델?: string };
}

export interface Character {
  /** 대사의 화자 이름 */
  이름: string;
  별칭: string[];
  /** 대사에 들어 있으면 경고할 표현 */
  금지: string[];
  /** 대사가 맞으면 경고할 정규식 */
  금지정규식: string[];
  설명?: string;
  file: string;
  body: string;
}

export interface Project {
  root: string;
  config: ProjectConfig;
  files: YarnFile[];
  characters: Character[];
  /** 불러오기 중 생긴 문제(설정·인물 카드) */
  diagnostics: Diagnostic[];
}

export function findProjectRoot(start: string): string | undefined {
  let dir = path.resolve(start);
  while (true) {
    if (fs.existsSync(path.join(dir, CONFIG_NAME))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

export function loadConfig(root: string): ProjectConfig {
  const raw = JSON.parse(fs.readFileSync(path.join(root, CONFIG_NAME), 'utf8')) as Partial<ProjectConfig>;
  return {
    이름: raw.이름 ?? path.basename(root),
    대사: raw.대사 ?? ['.'],
    인물: raw.인물,
    시작노드: raw.시작노드,
    명령: raw.명령,
    게임변수: raw.게임변수,
    태그: raw.태그,
    판보관: raw.판보관 ?? '.story-studio/판',
    메모: raw.메모 ?? '메모.md',
    AI: raw.AI && typeof raw.AI === 'object' ? raw.AI : undefined,
  };
}

export function listYarnFiles(root: string, config: ProjectConfig): string[] {
  const out = new Set<string>();
  for (const dir of config.대사) {
    const abs = path.resolve(root, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of walkFiles(abs)) if (f.endsWith('.yarn')) out.add(f);
  }
  return [...out].sort();
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

export function rel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}

/** overrides: 아직 저장하지 않은 편집 내용(상대 경로 → 내용). 점검을 실시간으로 돌릴 때 쓴다. */
export function loadProject(root: string, overrides?: Record<string, string>): Project {
  const config = loadConfig(root);
  const diagnostics: Diagnostic[] = [];
  const paths = listYarnFiles(root, config).map((abs) => rel(root, abs));
  for (const p of Object.keys(overrides ?? {})) if (p.endsWith('.yarn') && !paths.includes(p)) paths.push(p);
  const files = paths.sort().map((p) =>
    parseYarn(overrides?.[p] ?? fs.readFileSync(path.join(root, p), 'utf8'), p));
  const characters = config.인물 ? loadCharacters(root, config.인물, diagnostics, overrides) : [];
  return { root, config, files, characters, diagnostics };
}

/** 인물 카드: md 파일 머리의 --- YAML --- 에 이름·별칭·금지·금지정규식을 적는다. */
export function loadCharacters(root: string, dir: string, diagnostics: Diagnostic[], overrides?: Record<string, string>): Character[] {
  const abs = path.resolve(root, dir);
  if (!fs.existsSync(abs)) return [];
  const out: Character[] = [];
  for (const f of walkFiles(abs).filter((p) => p.endsWith('.md')).sort()) {
    const file = rel(root, f);
    const src = (overrides?.[file] ?? fs.readFileSync(f, 'utf8')).replace(/^﻿/u, '');
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(src);
    if (!m) continue; // 머리글 없는 md 는 인물 카드가 아니다(설명 문서 등)
    let meta: Record<string, unknown>;
    try {
      meta = (YAML.parse(m[1]!) ?? {}) as Record<string, unknown>;
    } catch (e) {
      diagnostics.push({ severity: 'error', code: 'character', file, line: 1, message: `인물 카드 머리글을 읽지 못했습니다: ${(e as Error).message}` });
      continue;
    }
    const name = typeof meta.이름 === 'string' ? meta.이름 : undefined;
    if (!name) {
      diagnostics.push({ severity: 'warning', code: 'character', file, line: 1, message: '인물 카드에 이름: 이 없습니다.' });
      continue;
    }
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);
    for (const re of list(meta.금지정규식)) {
      try { new RegExp(re, 'u'); } catch {
        diagnostics.push({ severity: 'error', code: 'character', file, line: 1, message: `금지정규식 "${re}" 이 올바르지 않습니다.` });
      }
    }
    out.push({
      이름: name,
      별칭: list(meta.별칭),
      금지: list(meta.금지),
      금지정규식: list(meta.금지정규식),
      설명: typeof meta.설명 === 'string' ? meta.설명 : undefined,
      file,
      body: m[2] ?? '',
    });
  }
  return out;
}
