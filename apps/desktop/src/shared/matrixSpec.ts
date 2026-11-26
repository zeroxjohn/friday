// A matrix on the board, drawn as a heatmap: a grid of numbers with a colour scale, optional row and column labels,
// and the value under the pointer. For what Mafs does not draw: weight matrices, attention scores, confusion matrices.
// A loss curve is not a matrix: it is a series in a graph (graphSpec.ts), where it shares axes, ranges, labels and pan.
import { z } from 'zod'

const num = z.number().finite()
const label = z.string().trim().max(24)

export const MatrixSpecShape = z.object({
  title: z.string().trim().max(120).optional().describe('Plain text; $…$ is maths.'),
  values: z.array(z.array(num).min(1).max(48)).min(1).max(48).describe('Rows of numbers, all the same length: values[row][col].'),
  rows: z.array(label).max(48).optional().describe('One label per row, e.g. the query tokens.'),
  cols: z.array(label).max(48).optional().describe('One label per column, e.g. the key tokens.'),
  rowTitle: z.string().trim().max(40).optional().describe('What the rows are, e.g. "query" or "true class".'),
  colTitle: z.string().trim().max(40).optional().describe('What the columns are, e.g. "key" or "predicted class".'),
  scale: z.enum(['sequential', 'diverging']).optional().describe('sequential: white to blue (attention, counts). diverging: red below 0, blue above (weights). Default: diverging when there are values on both sides of 0.'),
  min: num.optional().describe('The value at the light end of the scale. Default: the smallest value (or -max|v| when diverging).'),
  max: num.optional().describe('The value at the dark end. Default: the largest value.'),
  showValues: z.boolean().optional().describe('Write each value in its cell. Default: true up to 12 × 12 cells.'),
  decimals: z.number().int().min(0).max(4).optional().describe('Decimals for the written values. Default 2.'),
})

export type MatrixSpec = z.infer<typeof MatrixSpecShape>

/** The checks a schema cannot say, on a spec whose shape is right: one length for every row and label list. */
function matrixProblems(s: MatrixSpec): string[] {
  const out: string[] = []
  const cols = s.values[0].length
  s.values.forEach((r, i) => { if (r.length !== cols) out.push('values.' + i + ': every row needs ' + cols + ' values (the first row has ' + cols + ')') })
  if (s.rows && s.rows.length !== s.values.length) out.push('rows: one row label per row: ' + s.values.length)
  if (s.cols && s.cols.length !== cols) out.push('cols: one column label per column: ' + cols)
  if (s.min !== undefined && s.max !== undefined && !(s.min < s.max)) out.push('min: min must be less than max')
  return out
}

export const MATRIX_JSON_SCHEMA = z.toJSONSchema(MatrixSpecShape, { io: 'input' })

export function parseMatrixSpec(raw: unknown): { ok: true; spec: MatrixSpec } | { ok: false; errors: string[] } {
  const r = MatrixSpecShape.safeParse(raw)
  if (!r.success) return { ok: false, errors: r.error.issues.slice(0, 20).map((i) => (i.path.length ? i.path.join('.') + ': ' : '') + i.message) }
  const problems = matrixProblems(r.data)
  return problems.length ? { ok: false, errors: problems } : { ok: true, spec: r.data }
}

/** The colour scale a matrix uses: its kind and the values at its two ends. */
export function matrixScale(s: MatrixSpec): { kind: 'sequential' | 'diverging'; lo: number; hi: number } {
  const all = s.values.flat()
  const min = Math.min(...all), max = Math.max(...all)
  const kind = s.scale ?? (min < 0 && max > 0 ? 'diverging' : 'sequential')
  if (kind === 'diverging') {
    const m = Math.max(Math.abs(s.min ?? min), Math.abs(s.max ?? max)) || 1
    return { kind, lo: s.min ?? -m, hi: s.max ?? m }
  }
  const lo = s.min ?? Math.min(0, min), hi = s.max ?? (max > lo ? max : lo + 1)
  return { kind, lo, hi }
}

/** Where v sits on the scale: 0 to 1 for sequential, -1 to 1 for diverging (0 is white). */
export function scaleAt(sc: ReturnType<typeof matrixScale>, v: number) {
  if (sc.kind === 'diverging') return v >= 0 ? Math.min(1, v / (sc.hi || 1)) : -Math.min(1, v / (sc.lo || -1))
  return Math.min(1, Math.max(0, (v - sc.lo) / (sc.hi - sc.lo)))
}

/** The size a new matrix gets on the board: square cells, room for the labels and the legend. */
export function matrixSize(s: MatrixSpec): { width: number; height: number } {
  const cols = s.values[0].length, rows = s.values.length
  const cell = Math.max(28, Math.min(64, Math.floor(420 / Math.max(cols, rows))))
  const rowLabel = s.rows ? Math.min(140, 16 + 8 * Math.max(...s.rows.map((r) => r.length))) : 0
  return { width: 24 + rowLabel + (s.rowTitle ? 24 : 0) + cell * cols + 24, height: (s.title ? 36 : 12) + (s.colTitle ? 24 : 0) + (s.cols ? 28 : 0) + cell * rows + 44 }
}
