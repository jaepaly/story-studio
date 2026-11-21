// 화자 이름마다 늘 같은 색
const PALETTE = ['#c0392b', '#1d4ed8', '#7a2fb5', '#0f766e', '#b45309', '#be185d', '#4d7c0f', '#0369a1', '#9a3412', '#6d28d9'];

export function speakerColor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

export function fmtDate(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
