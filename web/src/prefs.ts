// 화면 설정(테마, 패널 열림·너비)을 이 브라우저에 기억해 둔다.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch { return fallback; }
}

/** localStorage 에 남는 useState */
export function usePersistent<T>(key: string, fallback: T) {
  const [v, setV] = useState<T>(() => read(key, fallback));
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 사생활 보호 모드 등 */ }
  }, [key, v]);
  return [v, setV] as const;
}

// ---------------- 테마 ----------------
export type ThemePref = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

const THEME_KEY = 'ss.theme';
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined;
let pref: ThemePref = read<ThemePref>(THEME_KEY, 'system');
const listeners = new Set<() => void>();

function resolved(): Theme {
  return pref === 'system' ? (media?.matches ? 'dark' : 'light') : pref;
}
function apply() {
  document.documentElement.dataset.theme = resolved();
  listeners.forEach((l) => l());
}
media?.addEventListener('change', apply);
apply();

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => `${pref}|${resolved()}`;

/** 지금 테마와, 시스템 → 밝게 → 어둡게 순으로 바꾸는 함수 */
export function useTheme() {
  const [p, t] = useSyncExternalStore(subscribe, snapshot).split('|') as [ThemePref, Theme];
  const cycle = useCallback(() => {
    pref = pref === 'system' ? 'light' : pref === 'light' ? 'dark' : 'system';
    try { localStorage.setItem(THEME_KEY, JSON.stringify(pref)); } catch { /* 무시 */ }
    apply();
  }, []);
  return { pref: p, theme: t, cycle };
}

export const THEME_LABEL: Record<ThemePref, string> = { system: '시스템 설정 따름', light: '밝은 화면', dark: '어두운 화면' };

// ---------------- 편집기 커서 위치(상태 표시줄용) ----------------
// 커서가 움직일 때마다 작업 화면 전체를 다시 그리지 않도록 따로 둔다.
let cursor: { line: number; col: number } | undefined;
const cursorListeners = new Set<() => void>();
export function setCursor(c: { line: number; col: number } | undefined) {
  if (c?.line === cursor?.line && c?.col === cursor?.col) return;
  cursor = c;
  cursorListeners.forEach((l) => l());
}
export function useCursor() {
  return useSyncExternalStore((l) => { cursorListeners.add(l); return () => { cursorListeners.delete(l); }; }, () => cursor);
}
