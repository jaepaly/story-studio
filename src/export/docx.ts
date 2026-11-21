// 대본(.docx). Word 에서 손본 뒤 PDF 로 만드는 편집용. html 과 같은 구성을 문단으로 짠다.
// 화자는 내어쓰기 + 탭으로 왼쪽 칸에 두어, 표 없이도 대본 모양이 유지되고 고치기 쉽다.

import {
  AlignmentType, BorderStyle, convertMillimetersToTwip, Document, Footer, Header, Packer, PageNumber,
  Paragraph, ShadingType, TabStopType, TextRun, type IRunOptions, type ISectionOptions,
} from 'docx';
import type { ExportModel, ScriptItem, SpokenItem } from './model.js';
import { circled } from './model.js';
import { fmtDay } from './html.js';
import type { ExportOptions } from './types.js';

const FONT = '맑은 고딕';
const FONT_ATTR = { ascii: FONT, eastAsia: FONT, hAnsi: FONT, cs: FONT };
const INK = '1A1A1A';
const SUB = '5F5F5F';
const ACC = '0B4F8A';
const OPT = '5B3AA0';
const COND = '8A6514';
const VAR = '106E95';
const PH = 'FFF2B3';

const mm = (n: number) => convertMillimetersToTwip(n);
const SPK = 27;   // 화자 칸 너비(mm)
const STEP = 5;   // 들여쓰기 한 단(mm)
const pt = (n: number) => Math.round(n * 2); // docx 글자 크기는 반 포인트

function run(text: string, o: Partial<IRunOptions> = {}): TextRun {
  return new TextRun({ text, font: FONT_ATTR, ...o });
}

/** {…} 표현식을 색으로 구분한 run 들 */
function richRuns(text: string, base: Partial<IRunOptions> = {}): TextRun[] {
  const out: TextRun[] = [];
  for (const part of text.split(/(\{[^{}]*\})/u)) {
    if (!part) continue;
    out.push(part.startsWith('{') ? run(part, { ...base, color: VAR, bold: true }) : run(part, base));
  }
  return out;
}

function line(depth: number, speaker: string | undefined, children: TextRun[], o: { shade?: string; before?: number; spkColor?: string } = {}): Paragraph {
  const left = mm(SPK + depth * STEP);
  return new Paragraph({
    children: speaker !== undefined ? [run(speaker, { bold: true, color: o.spkColor }), run('\t'), ...children] : children,
    indent: speaker !== undefined ? { left, hanging: left } : { left },
    tabStops: [{ type: TabStopType.LEFT, position: left }],
    spacing: { before: o.before ?? 0, after: 20, line: 276 },
    keepLines: true,
    shading: o.shade ? { type: ShadingType.CLEAR, fill: o.shade, color: 'auto' } : undefined,
  });
}

function small(text: string, color: string, o: Partial<IRunOptions> = {}): TextRun {
  return run(text, { size: pt(8.4), color, ...o });
}

function spoken(it: SpokenItem, opts: ExportOptions): Paragraph {
  const tail: TextRun[] = [];
  if (it.lineCondition) tail.push(small(`  조건 ${it.lineCondition}`, COND));
  if (opts.showTags && it.tags.length) tail.push(small(`  ${it.tags.map((t) => `#${t}`).join(' ')}`, '999999'));
  if (it.comment) tail.push(small(`  // ${it.comment}`, '8A8A8A', { italics: true }));
  if (it.placeholder) tail.push(small('  [임시]', '7A5B00', { bold: true }));
  const shade = it.placeholder ? PH : undefined;
  if (it.type === '대사') return line(it.depth, it.speaker ?? '', [...richRuns(it.text), ...tail], { shade });
  const color = it.type === '선택지' ? OPT : ACC;
  const who = it.speaker ? `${it.speaker}: ` : '';
  return line(it.depth, '', [run(`${circled(it.index ?? 1)} ${who}`, { color, bold: true }), ...richRuns(it.text, { color, bold: true }), ...tail], { shade });
}

function item(it: ScriptItem, opts: ExportOptions): Paragraph {
  switch (it.kind) {
    case 'spoken': return spoken(it, opts);
    case 'group':
      return line(it.depth, it.group === 'option' ? '▶ 선택' : '▶ 무작위', it.group === 'random' ? [small('아래 중 하나', SUB)] : [], { before: 60, spkColor: it.group === 'option' ? OPT : ACC });
    case 'cond':
      return line(it.depth, undefined, [small(it.label, COND, { bold: true }), ...(it.condition ? [small(` ${it.condition}`, COND)] : [])], { shade: 'F8F1E1', before: 40 });
    case 'command':
      return line(it.depth, undefined, [small(`[${it.name}${it.args ? ` ${it.args}` : ''}]`, SUB)]);
    case 'set':
      return line(it.depth, undefined, [small(it.text, VAR, { font: { ascii: 'Consolas', eastAsia: FONT, hAnsi: 'Consolas' } })]);
    case 'jump':
      return line(it.depth, undefined, [small(`${it.detour ? '↪ 다녀오기' : '→'} ${it.target}`, ACC)]);
    case 'return':
      return line(it.depth, undefined, [small('↩ 돌아감', ACC)]);
    case 'comment':
      return line(it.depth, undefined, [small(`// ${it.text}`, '8A8A8A', { italics: true })]);
  }
}

export async function buildDocx(model: ExportModel, opts: ExportOptions = {}): Promise<Buffer> {
  const titlePage = opts.titlePage ?? true;
  const pageBreak = opts.pageBreak ?? 'file';
  const day = fmtDay(model.date);
  const page = {
    size: { width: mm(210), height: mm(297) },
    margin: { top: mm(16), bottom: mm(15), left: mm(16), right: mm(16), header: mm(8), footer: mm(8) },
  };

  const body: Paragraph[] = [];
  let first = true;
  for (const f of model.files) {
    body.push(new Paragraph({
      children: [run(f.path, { size: pt(12.5), bold: true })],
      pageBreakBefore: !first && pageBreak !== 'none',
      keepNext: true,
      spacing: { before: first ? 0 : 240, after: 120 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: '333333', space: 2 } },
    }));
    first = false;
    for (const c of f.comments) body.push(new Paragraph({ children: [small(`// ${c}`, SUB, { italics: true })] }));
    f.nodes.forEach((n, k) => {
      const meta = n.headers.filter((h) => h.key !== 'position' && h.key !== 'colorID').map((h) => `${h.key}: ${h.value}`).join(' · ');
      body.push(new Paragraph({
        children: [run(n.title, { size: pt(10.5), bold: true }), ...(meta ? [small(`   ${meta}`, SUB)] : [])],
        pageBreakBefore: pageBreak === 'node' && k > 0,
        keepNext: true,
        spacing: { before: 200, after: 80 },
        shading: { type: ShadingType.CLEAR, fill: 'F1F1EF', color: 'auto' },
        border: { left: { style: BorderStyle.SINGLE, size: 18, color: ACC, space: 4 } },
      }));
      for (const it of n.items) body.push(item(it, opts));
    });
  }

  const sections: ISectionOptions[] = [];
  if (titlePage) {
    const nodeCount = model.files.reduce((s, f) => s + f.nodes.length, 0);
    const speakers = model.characters.filter((c) => c.대사수 > 0).map((c) => c.이름);
    const placeholders = model.rows.filter((r) => r.임시).length;
    const fact = (k: string, v: string) => new Paragraph({ children: [small(`${k}  `, SUB), run(v, { size: pt(9.5) })], spacing: { after: 60 } });
    const cover: Paragraph[] = [
      new Paragraph({ children: [run('대   본', { size: pt(11), color: SUB })], spacing: { before: mm(40) / 1 } }),
      new Paragraph({ children: [run(model.projectName, { size: pt(26), bold: true })], spacing: { before: 60, after: 60 } }),
      new Paragraph({ children: [run(day, { size: pt(11), color: SUB })], spacing: { after: 400 } }),
      fact('파일', String(model.files.length)),
      fact('노드', String(nodeCount)),
      fact('대사·선택지', String(model.rows.length)),
      ...(speakers.length ? [fact('화자', speakers.join(', '))] : []),
      ...(placeholders ? [fact('임시 줄', `${placeholders}줄 (노란 바탕)`)] : []),
      new Paragraph({ children: [run('차례', { size: pt(11), bold: true })], spacing: { before: 400, after: 100 } }),
      ...model.files.flatMap((f) => [
        new Paragraph({ children: [run(f.path, { bold: true, size: pt(9) })], spacing: { before: 60 } }),
        ...f.nodes.map((n, i) => new Paragraph({ children: [small(`${i + 1}. ${n.title}`, SUB, { size: pt(9) })], indent: { left: mm(5) } })),
      ]),
    ];
    sections.push({ properties: { page }, children: cover });
  }
  sections.push({
    properties: { page },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [small(model.projectName, '888888', { size: pt(7.5) })] })] }) },
    footers: {
      default: new Footer({
        children: [new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun({ children: [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES], font: FONT_ATTR, size: pt(8), color: '666666' })],
        })],
      }),
    },
    children: body.length ? body : [new Paragraph({ children: [run('내보낼 대사가 없습니다.')] })],
  });

  const doc = new Document({
    creator: 'Story Studio',
    title: `${model.projectName} 대본`,
    styles: {
      default: {
        document: { run: { font: FONT_ATTR, size: pt(9.6), color: INK }, paragraph: { spacing: { line: 276 }, autoSpaceEastAsianText: false, autoSpaceLatinAndEastAsianText: false } },
      },
    },
    sections,
  });
  return Packer.toBuffer(doc);
}
