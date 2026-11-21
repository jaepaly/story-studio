// 원래 줄과 후보 줄의 글자 단위 차이(바뀐 글자 강조용). 대사 한 줄은 짧아서 LCS 로 충분하다.
export type Piece = { kind: 'same' | 'add' | 'del'; text: string };

export function charDiff(a: string, b: string): { before: Piece[]; after: Piece[] } {
  const A = [...a], B = [...b];
  // 너무 길면 통째로 바뀐 것으로 본다
  if (A.length * B.length > 250_000) return { before: [{ kind: 'del', text: a }], after: [{ kind: 'add', text: b }] };
  const n = A.length, m = B.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const before: Piece[] = [], after: Piece[] = [];
  const put = (arr: Piece[], kind: Piece['kind'], ch: string) => {
    const last = arr[arr.length - 1];
    if (last && last.kind === kind) last.text += ch; else arr.push({ kind, text: ch });
  };
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { put(before, 'same', A[i]!); put(after, 'same', B[j]!); i++; j++; }
    else if (j < m && (i >= n || dp[i]![j + 1]! >= dp[i + 1]![j]!)) { put(after, 'add', B[j]!); j++; }
    else { put(before, 'del', A[i]!); i++; }
  }
  return { before: tidy(before), after: tidy(after) };
}

/** 한두 글자짜리 같은 조각이 바뀐 조각 사이에 끼면 읽기 어려워서 바뀐 쪽에 붙인다 */
function tidy(ps: Piece[]): Piece[] {
  const out: Piece[] = [];
  for (let k = 0; k < ps.length; k++) {
    const p = ps[k]!;
    const prev = out[out.length - 1], next = ps[k + 1];
    if (p.kind === 'same' && p.text.trim().length <= 1 && prev && prev.kind !== 'same' && next && next.kind === prev.kind) {
      prev.text += p.text + next.text; k++; continue;
    }
    if (prev && prev.kind === p.kind) prev.text += p.text; else out.push({ ...p });
  }
  return out;
}
