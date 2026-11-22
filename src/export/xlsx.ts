// 대사표(.xlsx). 시트 셋: 대사표 / 인물 / 변수·명령.

import ExcelJS from 'exceljs';
import type { ExportModel, TableRow } from './model.js';

const FONT = '맑은 고딕';
const HEAD_FILL = '1F2A44';
const BORDER_COLOR = 'BBBBBB';
const OPTION_FILL = 'E8F0FF';
const RANDOM_FILL = 'F1ECFA';
const PLACEHOLDER_FILL = 'FFF2B3';

interface Col { header: string; width: number; key: string }

export const TABLE_COLUMNS: Col[] = [
  { header: '번호', key: '번호', width: 6 },
  { header: 'ID', key: 'ID', width: 18 },
  { header: '파일', key: '파일', width: 16 },
  { header: '노드', key: '노드', width: 16 },
  { header: '순서', key: '순서', width: 6 },
  { header: '종류', key: '종류', width: 8 },
  { header: '화자', key: '화자', width: 12 },
  { header: '대사', key: '대사', width: 52 },
  { header: '글자 수', key: '글자수', width: 7 },
  { header: '조건', key: '조건', width: 24 },
  { header: '연출·명령', key: '연출', width: 26 },
  { header: '다음', key: '다음', width: 14 },
  { header: '태그', key: '태그', width: 16 },
  { header: '비고', key: '비고', width: 24 },
  { header: '원본 줄', key: '줄', width: 8 },
  { header: '검수 상태', key: '검수상태', width: 11 },
  { header: '검수 의견', key: '검수의견', width: 32 },
];

/** 검수 상태 칸에서 고르는 값 */
export const REVIEW_STATES = ['확인 전', '수정 요청', '확정'];
const col = (key: string) => TABLE_COLUMNS.findIndex((c) => c.key === key) + 1;

const thin = { style: 'thin' as const, color: { argb: `FF${BORDER_COLOR}` } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
const fill = (hex: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${hex}` } });

function sheet(wb: ExcelJS.Workbook, name: string, cols: Col[], data: Record<string, unknown>[], style?: (row: ExcelJS.Row, i: number) => void) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, xSplit: 0 }] });
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  const head = ws.getRow(1);
  head.height = 20;
  head.eachCell((cell) => {
    cell.font = { name: FONT, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = fill(HEAD_FILL);
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = BORDER;
  });
  data.forEach((d, i) => {
    const row = ws.addRow(d);
    row.eachCell({ includeEmpty: true }, (cell, colNo) => {
      if (colNo > cols.length) return;
      cell.font = { name: FONT, size: 10 };
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = BORDER;
    });
    style?.(row, i);
  });
  if (data.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

export async function buildXlsx(model: ExportModel): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Story Studio';
  wb.title = `${model.projectName} 대사표`;
  wb.created = model.date;

  const rows = model.rows;
  const ws = sheet(wb, '대사표', TABLE_COLUMNS, rows as unknown as Record<string, unknown>[], (row, i) => {
    const r: TableRow = rows[i]!;
    const bg = r.임시 ? PLACEHOLDER_FILL : r.종류 === '선택지' ? OPTION_FILL : r.종류 === '무작위' ? RANDOM_FILL : undefined;
    if (bg) row.eachCell({ includeEmpty: true }, (c, n) => { if (n <= TABLE_COLUMNS.length) c.fill = fill(bg); });
    for (const k of ['번호', '순서', '글자수', '줄', '검수상태']) row.getCell(col(k)).alignment = { vertical: 'top', horizontal: 'center' };
    const sm = { name: FONT, size: 9, color: { argb: 'FF555555' } };
    for (const k of ['연출', '태그', '비고']) row.getCell(col(k)).font = sm;
    row.getCell(col('화자')).font = { name: FONT, size: 10, bold: true };
    // 검수 상태: 목록에서 고르기. 처음엔 '확인 전'
    const st = row.getCell(col('검수상태'));
    st.value = REVIEW_STATES[0]!;
    st.dataValidation = { type: 'list', allowBlank: true, formulae: [`"${REVIEW_STATES.join(',')}"`] };
  });
  ws.views = [{ state: 'frozen', ySplit: 1, xSplit: 2 }];
  // 상태에 따라 칸 색(수정 요청: 빨강 기운, 확정: 초록 기운)
  if (rows.length) {
    const L = String.fromCharCode(64 + col('검수상태'));
    const ref = `${L}2:${L}${rows.length + 1}`;
    ws.addConditionalFormatting({ ref, rules: [
      { type: 'containsText', operator: 'containsText', text: '수정 요청', priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFADBD8' } } } },
      { type: 'containsText', operator: 'containsText', text: '확정', priority: 2, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFDFF2E1' } } } },
    ] });
  }

  const chars = model.characters.map((c) => ({
    이름: c.이름, 별칭: c.별칭.join(', '), 설명: c.설명, 대사수: c.대사수, 카드: c.카드 ? c.파일 : '(카드 없음)',
  }));
  sheet(wb, '인물', [
    { header: '이름', key: '이름', width: 16 },
    { header: '별칭', key: '별칭', width: 20 },
    { header: '설명', key: '설명', width: 50 },
    { header: '대사 수', key: '대사수', width: 9 },
    { header: '카드', key: '카드', width: 30 },
  ], chars);

  const vc: Record<string, unknown>[] = [
    ...model.variables.map((v) => ({
      종류: '변수', 이름: v.이름,
      설명: [v.선언 ? `처음 값 ${v.선언}` : '', v.게임변수 ? '게임이 값을 넣음' : ''].filter(Boolean).join(' · '),
      횟수: `읽기 ${v.읽는곳} · 바꾸기 ${v.바꾸는곳}`, 처음: v.처음,
    })),
    ...model.commands.map((c) => ({
      종류: '명령', 이름: c.이름,
      설명: [c.등록 === false ? '게임에 등록 안 됨' : c.등록 ? '등록됨' : '', `예: ${c.예}`].filter(Boolean).join(' · '),
      횟수: `${c.횟수}번`, 처음: c.처음,
    })),
  ];
  sheet(wb, '변수·명령', [
    { header: '종류', key: '종류', width: 8 },
    { header: '이름', key: '이름', width: 22 },
    { header: '설명', key: '설명', width: 46 },
    { header: '쓴 횟수', key: '횟수', width: 18 },
    { header: '처음 나온 곳', key: '처음', width: 36 },
  ], vc);

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
