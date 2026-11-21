// 빠르게 찾기(Ctrl+P): 노드·파일·인물 이름을 몇 글자만 쳐서 바로 간다.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectData } from './api';
import { Icon, type IconName } from './icons';
import { speakerColor } from './util';

export interface QuickItem {
  kind: 'node' | 'file' | 'character';
  label: string;
  sub: string;
  file: string;
  line: number;
}

const KIND: Record<QuickItem['kind'], { name: string; icon: IconName }> = {
  node: { name: '노드', icon: 'graph' },
  file: { name: '파일', icon: 'file' },
  character: { name: '인물', icon: 'user' },
};

/** 글자가 차례대로 들어 있으면 맞은 것으로 본다. 붙어 있을수록, 앞에 있을수록 점수가 높다. */
function score(text: string, query: string): number {
  const t = text.toLowerCase();
  const qy = query.toLowerCase().replace(/\s+/gu, '');
  if (!qy) return 1;
  const at = t.indexOf(qy);
  if (at >= 0) return 1000 - at - t.length * 0.1;
  let i = 0; let s = 0; let last = -2;
  for (let k = 0; k < t.length && i < qy.length; k++) {
    if (t[k] === qy[i]) { s += last === k - 1 ? 3 : 1; last = k; i++; }
  }
  return i === qy.length ? s : -1;
}

export function buildQuickItems(data: ProjectData): QuickItem[] {
  const items: QuickItem[] = [];
  for (const n of data.nodes) items.push({ kind: 'node', label: n.title, sub: `${n.file} · ${n.line}줄`, file: n.file, line: n.line });
  for (const c of data.characters) items.push({ kind: 'character', label: c.이름, sub: c.설명 || c.file, file: c.file, line: 1 });
  for (const f of data.files) items.push({ kind: 'file', label: f.path.split('/').pop() ?? f.path, sub: f.path, file: f.path, line: 1 });
  items.push({ kind: 'file', label: 'story-studio.json', sub: '프로젝트 설정', file: 'story-studio.json', line: 1 });
  return items;
}

export function QuickOpen({ items, onPick, onClose }: { items: QuickItem[]; onPick: (it: QuickItem) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => items
    .map((it) => ({ it, s: Math.max(score(it.label, query), score(it.sub, query) - 500) }))
    .filter((r) => r.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 50)
    .map((r) => r.it), [items, query]);

  useEffect(() => setSel(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector('.qo-item.on')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const pick = (it?: QuickItem) => { if (it) { onPick(it); onClose(); } };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="quick-open" role="dialog" aria-label="빠르게 찾기" onMouseDown={(e) => e.stopPropagation()}>
        <div className="qo-input">
          <Icon name="search" />
          <input autoFocus value={query} placeholder="노드, 파일, 인물 이름을 쳐 보세요"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              else if (e.key === 'Enter') { e.preventDefault(); pick(results[sel]); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }} />
          <kbd>Esc</kbd>
        </div>
        <div className="qo-list" ref={listRef}>
          {results.map((it, i) => (
            <div key={it.kind + it.file + it.label + it.line} className={`qo-item ${i === sel ? 'on' : ''}`}
              onMouseEnter={() => setSel(i)} onClick={() => pick(it)}>
              {it.kind === 'character'
                ? <span className="qo-swatch" style={{ background: speakerColor(it.label) }} />
                : <Icon name={KIND[it.kind].icon} className="qo-icon" />}
              <span className="qo-label">{it.label}</span>
              <span className="qo-sub">{it.sub}</span>
              <span className="qo-kind">{KIND[it.kind].name}</span>
            </div>
          ))}
          {results.length === 0 && <div className="qo-empty">맞는 이름이 없습니다.</div>}
        </div>
        <div className="qo-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 고르기</span><span><kbd>Enter</kbd> 열기</span></div>
      </div>
    </div>
  );
}
