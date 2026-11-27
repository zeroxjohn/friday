// A line diff of a cell's code, for the change an agent made: removed lines, added lines, and the lines around them.
// Longest common subsequence on lines; past MAX_CELLS of table the whole cell shows as replaced.

export type DiffRow = { kind: 'same' | 'del' | 'add'; text: string } | { kind: 'skip'; count: number }

const MAX_CELLS = 400_000

/** "a\nb\nc" → "a\nB\nc": same a, del b, add B, same c. Runs of unchanged lines longer than 2 × context fold into a skip row. */
export function lineDiff(before: string, after: string, context = 2): DiffRow[] {
  const a = before.split('\n'), b = after.split('\n')
  const rows: DiffRow[] = []
  if (a.length * b.length > MAX_CELLS) {
    rows.push(...a.map((text) => ({ kind: 'del' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text })))
    return rows
  }
  // lcs[i][j]: the longest common run of a[i..] and b[j..]
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const all: { kind: 'same' | 'del' | 'add'; text: string }[] = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { all.push({ kind: 'same', text: a[i] }); i++; j++ }
    else if (i < a.length && (j >= b.length || lcs[i + 1][j] >= lcs[i][j + 1])) all.push({ kind: 'del', text: a[i++] })
    else all.push({ kind: 'add', text: b[j++] })
  }
  for (let k = 0; k < all.length;) {
    if (all[k].kind !== 'same') { rows.push(all[k++]); continue }
    let end = k
    while (end < all.length && all[end].kind === 'same') end++
    const head = k === 0 ? 0 : context, tail = end === all.length ? 0 : context
    if (end - k > head + tail + 1) {
      rows.push(...all.slice(k, k + head), { kind: 'skip', count: end - k - head - tail }, ...all.slice(end - tail, end))
    } else rows.push(...all.slice(k, end))
    k = end
  }
  return rows
}
