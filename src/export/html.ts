// 대본(.html). 화면에서 읽고, 브라우저 인쇄(또는 headless Chrome)로 A4 PDF 를 만든다.

import type { ExportModel, ScriptItem, ScriptNode, SpokenItem } from './model.js';
import { circled } from './model.js';
import type { ExportOptions } from './types.js';

export function esc(s: string): string {
  return s.replace(/[&<>"']/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** {…} 표현식을 눈에 띄게 남긴다 */
function richText(s: string): string {
  return esc(s).replace(/\{[^{}]*\}/gu, (m) => `<span class="var">${m}</span>`);
}

export function fmtDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}. ${p(d.getMonth() + 1)}. ${p(d.getDate())}.`;
}

const anchor = (title: string) => `n-${encodeURIComponent(title)}`;

/** 들여쓰기 한 단마다 세로 안내선 하나 */
function guides(depth: number): string {
  if (!depth) return '';
  const g = Array.from({ length: depth }, (_, k) => `linear-gradient(var(--guide),var(--guide)) ${k * 5}mm 0/.6pt 100% no-repeat`);
  return `;background:${g.join(',')}`;
}

function row(depth: number, spk: string, body: string, cls = ''): string {
  return `<div class="row ${cls}"><div class="spk">${spk}</div><div class="txt" style="--d:${depth}${guides(depth)}">${body}</div></div>`;
}

function spoken(it: SpokenItem, opts: ExportOptions): string {
  const extra: string[] = [];
  if (it.lineCondition) extra.push(`<span class="lc">조건 ${esc(it.lineCondition)}</span>`);
  if (opts.showTags && it.tags.length) extra.push(`<span class="tag">${esc(it.tags.map((t) => `#${t}`).join(' '))}</span>`);
  if (it.comment) extra.push(`<span class="cm">// ${esc(it.comment)}</span>`);
  if (it.placeholder) extra.push('<span class="ph-badge">임시</span>');
  const tail = extra.length ? ` ${extra.join(' ')}` : '';
  const ph = it.placeholder ? ' ph' : '';
  if (it.type === '대사') return row(it.depth, esc(it.speaker ?? ''), `<span class="ln">${richText(it.text)}</span>${tail}`, `line${ph}`);
  const who = it.speaker ? `${esc(it.speaker)}: ` : '';
  const mark = it.type === '선택지' ? circled(it.index ?? 1) : `${circled(it.index ?? 1)}`;
  return row(it.depth, '', `<span class="opt">${mark} ${who}${richText(it.text)}</span>${tail}`, `${it.type === '선택지' ? 'option' : 'random'}${ph}`);
}

function item(it: ScriptItem, opts: ExportOptions, titles: Set<string>): string {
  switch (it.kind) {
    case 'spoken': return spoken(it, opts);
    case 'group':
      return row(it.depth, it.group === 'option' ? '▶ 선택' : '▶ 무작위', it.group === 'random' ? '<span class="hint">아래 중 하나</span>' : '', `group ${it.group}`);
    case 'cond':
      return row(it.depth, '', `<span class="cond"><b>${esc(it.label)}</b>${it.condition ? ` ${esc(it.condition)}` : ''}</span>`, 'condrow');
    case 'command':
      return row(it.depth, '', `<span class="dir">[${esc(it.name)}${it.args ? ` ${esc(it.args)}` : ''}]</span>`, 'cmd');
    case 'set':
      return row(it.depth, '', `<span class="set">${esc(it.text)}</span>`, 'cmd');
    case 'jump': {
      const target = titles.has(it.target) ? `<a href="#${anchor(it.target)}">${esc(it.target)}</a>` : esc(it.target);
      return row(it.depth, '', `<span class="jump">${it.detour ? '↪ 다녀오기' : '→'} ${target}</span>`, 'cmd');
    }
    case 'return': return row(it.depth, '', '<span class="jump">↩ 돌아감</span>', 'cmd');
    case 'comment': return row(it.depth, '', `<span class="cm">// ${esc(it.text)}</span>`, 'cmd');
  }
}

function nodeHtml(n: ScriptNode, opts: ExportOptions, titles: Set<string>, pb: boolean): string {
  const meta = n.headers.filter((h) => h.key !== 'position' && h.key !== 'colorID').map((h) => `${esc(h.key)}: ${esc(h.value)}`).join(' · ');
  return `<section class="node${pb ? ' pb' : ''}" id="${anchor(n.title)}">
<h3>${esc(n.title)}${meta ? ` <small>${meta}</small>` : ''}</h3>
${n.items.map((it) => item(it, opts, titles)).join('\n')}
</section>`;
}

export function buildHtml(model: ExportModel, opts: ExportOptions = {}): string {
  const titlePage = opts.titlePage ?? true;
  const pageBreak = opts.pageBreak ?? 'file';
  const titles = new Set(model.files.flatMap((f) => f.nodes.map((n) => n.title)));
  const nodeCount = model.files.reduce((s, f) => s + f.nodes.length, 0);
  const speakers = model.characters.filter((c) => c.대사수 > 0).map((c) => c.이름);
  const placeholders = model.rows.filter((r) => r.임시).length;
  const day = fmtDay(model.date);

  let first = !titlePage;
  const body = model.files.map((f) => {
    const filePb = pageBreak === 'file' || pageBreak === 'node' ? !first : false;
    first = false;
    const nodes = f.nodes.map((n, k) => nodeHtml(n, opts, titles, pageBreak === 'node' && k > 0)).join('\n');
    const cm = f.comments.length ? `<div class="filecm">${f.comments.map((c) => `<p>// ${esc(c)}</p>`).join('')}</div>` : '';
    return `<article class="file${filePb ? ' pb' : ''}"><h2>${esc(f.path)}</h2>${cm}\n${nodes}</article>`;
  }).join('\n');

  const toc = model.files.map((f) => `<li><b>${esc(f.path)}</b><ol>${f.nodes.map((n) => `<li><a href="#${anchor(n.title)}">${esc(n.title)}</a></li>`).join('')}</ol></li>`).join('');
  const cover = titlePage ? `<section class="cover">
<p class="kicker">대본</p>
<h1>${esc(model.projectName)}</h1>
<p class="date">${day}</p>
<table class="facts">
<tr><th>분량</th><td>파일 ${model.files.length} · 노드 ${nodeCount} · 대사·선택지 ${model.rows.length}</td></tr>
${speakers.length ? `<tr><th>화자</th><td>${esc(speakers.join(', '))}</td></tr>` : ''}
${placeholders ? `<tr><th>임시 줄</th><td><span class="ph-badge">임시</span> ${placeholders}줄 (노란 바탕)</td></tr>` : ''}
</table>
<div class="legend">
<span><b>▶ 선택</b> 플레이어가 고르는 선택지</span>
<span><span class="cond"><b>조건</b></span> 조건이 맞을 때만 나오는 부분</span>
<span><span class="dir">[연출]</span> 게임 명령·연출</span>
<span><span class="jump">→ 노드</span> 다음으로 넘어가는 곳</span>
<span><span class="var">{$변수}</span> 게임에서 값이 들어가는 자리</span>
</div>
<h2 class="toc-h">차례</h2>
<ol class="toc">${toc}</ol>
</section>` : '';

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Story Studio">
<title>${esc(model.projectName)} 대본 ${esc(day)}</title>
<style>${CSS(model.projectName, titlePage)}</style>
</head>
<body>
<div class="toolbar"><b>${esc(model.projectName)}</b> 대본 · ${day}<button onclick="window.print()">인쇄 / PDF로 저장</button><span>인쇄 창에서 '대상: PDF로 저장', 용지 A4, '머리글과 바닥글'을 끄면 쪽 번호만 남습니다.</span></div>
<main class="paper">
${cover}
${body}
</main>
</body>
</html>
`;
}

function CSS(name: string, titlePage: boolean): string {
  const runningTitle = name.replace(/["\\]/gu, '');
  return `
@page{size:A4;margin:16mm 16mm 15mm;
  @top-right{content:"${runningTitle}";font:7.5pt "Malgun Gothic",sans-serif;color:#888}
  @bottom-center{content:counter(page) " / " counter(pages);font:8pt "Malgun Gothic",sans-serif;color:#666}}
${titlePage ? '@page:first{@top-right{content:none}@bottom-center{content:none}}' : ''}
:root{--ink:#1a1a1a;--sub:#5f5f5f;--acc:#0b4f8a;--opt:#5b3aa0;--cond:#8a6514;--cond-bg:#f8f1e1;--line:#d6d6d6;--guide:#cfcfcf;--ph:#fff2b3;--var:#106e95}
*{box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;background:#e9e7e3;color:var(--ink);font-family:"Malgun Gothic","맑은 고딕","Apple SD Gothic Neo","Noto Sans KR",sans-serif;font-size:9.6pt;line-height:1.45}
.toolbar{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;padding:8px 16px;background:#23211e;color:#eee;font-size:13px}
.toolbar button{font:inherit;padding:4px 12px;border:0;border-radius:6px;background:#3e5fb4;color:#fff;cursor:pointer}
.toolbar span{color:#bbb;font-size:12px}
.paper{max-width:210mm;margin:16px auto;background:#fff;padding:16mm;box-shadow:0 1px 6px rgba(0,0,0,.15)}
@media (max-width:640px){.paper{padding:16px;margin:0}}
@media print{body{background:#fff}.toolbar{display:none}.paper{max-width:none;margin:0;padding:0;box-shadow:none}a{color:inherit;text-decoration:none}}
.pb{break-before:page}
@media screen{.file + .file{margin-top:12mm;padding-top:6mm;border-top:1px dashed #ccc}}
.cover{min-height:240mm;display:flex;flex-direction:column;justify-content:flex-start;padding-top:40mm}
.cover + article{break-before:page}
.kicker{margin:0;color:var(--sub);font-size:11pt;letter-spacing:.3em}
h1{font-size:26pt;margin:2mm 0 1mm;line-height:1.2}
.date{margin:0 0 10mm;color:var(--sub);font-size:11pt}
.facts{border-collapse:collapse;margin-bottom:8mm;font-size:9.5pt}
.facts th{text-align:left;color:var(--sub);font-weight:normal;padding:1.5mm 3mm 1.5mm 0;white-space:nowrap}
.facts td{padding:1.5mm 8mm 1.5mm 0}
.legend{display:flex;flex-direction:column;gap:1.4mm;font-size:8.6pt;color:var(--sub);border-left:2px solid var(--line);padding-left:4mm;margin-bottom:8mm}
.toc-h{font-size:11pt;border:0;margin:0 0 2mm}
.toc{margin:0;padding-left:5mm;font-size:9pt;columns:2;column-gap:10mm}
.toc li{break-inside:avoid}
.toc ol{padding-left:5mm;margin:.5mm 0 2mm;color:var(--sub)}
.toc a{color:inherit;text-decoration:none}
h2{font-size:12.5pt;margin:0 0 3mm;padding-bottom:1mm;border-bottom:1.4px solid #333;break-after:avoid}
h3{font-size:10.5pt;margin:6mm 0 2mm;padding:1mm 2mm;background:#f1f1ef;border-left:3px solid var(--acc);break-after:avoid}
h3 small{font-weight:normal;color:var(--sub);font-size:8pt;margin-left:2mm}
.node:first-of-type h3,.pb > h3{margin-top:0}
.filecm{font-size:8.4pt;color:var(--sub);font-style:italic;margin:-1mm 0 3mm}
.filecm p{margin:0}
.row{display:grid;grid-template-columns:27mm 1fr;break-inside:avoid}
.spk{font-weight:700;padding-right:2mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.txt{padding:.25mm 0 .25mm calc(var(--d) * 5mm + 1.2mm * min(var(--d), 1))}
.row.line + .row.line .txt{padding-top:.25mm}
.row.group .spk{color:var(--opt);padding-top:1.2mm}
.row.group .txt{padding-top:1.2mm}
.opt{color:var(--opt);font-weight:600}
.random .opt{color:var(--acc)}
.hint{color:var(--sub);font-size:8pt}
.cond{display:inline-block;background:var(--cond-bg);color:var(--cond);font-size:8.6pt;padding:0 1.6mm;border-radius:1mm;margin:.6mm 0}
.cond b{margin-right:1mm}
.lc{color:var(--cond);font-size:8pt;white-space:nowrap}
.dir{color:var(--sub);font-size:8.6pt}
.set{color:var(--var);font-family:Consolas,"Malgun Gothic",monospace;font-size:8pt}
.jump{color:var(--acc);font-size:8.6pt}
.jump a{color:inherit}
.cm{color:#8a8a8a;font-style:italic;font-size:8.2pt}
.tag{color:#999;font-family:Consolas,monospace;font-size:7.4pt}
.var{color:var(--var);font-weight:600}
.row.ph .txt{background-color:var(--ph) !important}
.ph-badge{display:inline-block;font-size:7pt;font-weight:700;color:#7a5b00;border:1px solid #d9b84a;background:var(--ph);border-radius:1mm;padding:0 1mm;vertical-align:1px}
`;
}
