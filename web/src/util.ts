// 화자 이름마다 늘 같은 색. 밝기는 테마(--speaker-l)가 정해서 어두운 화면에서도 읽힌다.
const HUES = [4, 218, 272, 172, 30, 330, 96, 198, 16, 250];

export function speakerColor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return `hsl(${HUES[h % HUES.length]} var(--speaker-s) var(--speaker-l))`;
}

export function fmtDate(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
