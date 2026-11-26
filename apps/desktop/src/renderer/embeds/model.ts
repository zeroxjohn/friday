// A graph spec compiled once, then evaluated with the current slider values and point places. The live view
// (GraphView.tsx) and the canvas picture (preview.ts) both read graphs through this, so they always agree.
import { gradient, mustCompile, slope, type Compiled } from '../../shared/mathExpr'
import { parseGraphSpec, type GraphColor, type GraphPlot, type GraphSpec, type GraphState } from '../../shared/graphSpec'

type V2 = [number, number]

interface CompiledGraph {
  spec: GraphSpec
  names: string[]
  plots: { f?: Compiled; px?: Compiled; py?: Compiled }[]
  points: { x?: Compiled; y?: Compiled }[]
  vectors: { from: (Compiled | number)[]; to: (Compiled | number)[] }[]
  fields: { dx?: Compiled; dy?: Compiled; g?: Compiled }[]
  descents: { f: Compiled; rate: Compiled | number }[]
}

const cache = new WeakMap<object, { ok: true; c: CompiledGraph } | { ok: false; errors: string[] }>()

/** The spec checked and compiled, once per spec object. A spec that fails the check (a hand-edited file) is an error card. */
export function compileGraph(raw: unknown): { ok: true; c: CompiledGraph } | { ok: false; errors: string[] } {
  if (raw && typeof raw === 'object') {
    const hit = cache.get(raw)
    if (hit) return hit
  }
  const parsed = parseGraphSpec(raw)
  let out: { ok: true; c: CompiledGraph } | { ok: false; errors: string[] }
  if (!parsed.ok) out = parsed
  else {
    const spec = parsed.spec
    const names = (spec.params ?? []).map((p) => p.name)
    const c = (text: string, vars: string[]) => mustCompile(text, [...vars, ...names])
    const either = (v: string | number) => (typeof v === 'number' ? v : c(v, []))
    out = {
      ok: true,
      c: {
        spec, names,
        plots: (spec.plots ?? []).map((p) => p.kind === 'function' ? { f: c(p.y, ['x']) } : p.kind === 'parametric' ? { px: c(p.x, ['t']), py: c(p.y, ['t']) } : {}),
        points: (spec.points ?? []).map((p) => ({ x: typeof p.x === 'string' ? c(p.x, []) : undefined, y: typeof p.y === 'string' ? c(p.y, []) : undefined })),
        vectors: (spec.vectors ?? []).map((v) => ({ from: (v.from ?? [0, 0]).map(either), to: v.to.map(either) })),
        fields: (spec.fields ?? []).map((f) => f.gradient ? { g: c(f.gradient, ['x', 'y']) } : { dx: c(f.dx!, ['x', 'y']), dy: c(f.dy!, ['x', 'y']) }),
        descents: (spec.descents ?? []).map((d) => ({ f: c(d.f, ['x', 'y']), rate: either(d.rate) })),
      },
    }
  }
  if (raw && typeof raw === 'object') cache.set(raw, out)
  return out
}

export interface ResolvedPoint { id?: string; at: V2; label?: string; color: GraphColor; draggable: boolean; on?: (x: number) => number }

/** The graph at one moment: every function bound to the slider values, every point placed. */
export interface Resolved {
  spec: GraphSpec
  params: Record<string, number>
  fn: (i: number) => ((x: number) => number) | null
  xy: (i: number) => ((t: number) => V2) | null
  plotById: Map<string, number>
  points: ResolvedPoint[]
  vectors: { from: V2; to: V2 }[]
  fields: { at: (p: V2) => V2; level?: (x: number, y: number) => number }[]
  descents: V2[][]
}

/** Slider values: what the person saved, else the spec's, each kept inside its slider's range. */
export function paramValues(spec: GraphSpec, state?: GraphState): Record<string, number> {
  const out: Record<string, number> = {}
  for (const p of spec.params ?? []) {
    const saved = state?.params?.[p.name]
    out[p.name] = typeof saved === 'number' && Number.isFinite(saved) ? Math.min(p.max, Math.max(p.min, saved)) : p.value
  }
  return out
}

export function resolveGraph(c: CompiledGraph, state?: GraphState): Resolved {
  const spec = c.spec
  const params = paramValues(spec, state)
  const val = (v: Compiled | number) => (typeof v === 'number' ? v : v(params))
  const fns = c.plots.map((p) => (p.f ? (x: number) => p.f!({ ...params, x }) : null))
  const xys = c.plots.map((p) => (p.px ? (t: number): V2 => [p.px!({ ...params, t }), p.py!({ ...params, t })] : null))
  const plotById = new Map<string, number>()
  ;(spec.plots ?? []).forEach((p, i) => p.id && plotById.set(p.id, i))
  const points: ResolvedPoint[] = (spec.points ?? []).map((p, i) => {
    const on = p.on !== undefined ? fns[plotById.get(p.on) ?? -1] ?? undefined : undefined
    const saved = p.id ? state?.points?.[p.id] : undefined
    const x = saved && p.draggable ? saved[0] : c.points[i].x ? c.points[i].x!(params) : Number(p.x)
    const y = on ? on(x) : saved && p.draggable ? saved[1] : c.points[i].y ? c.points[i].y!(params) : Number(p.y)
    return { id: p.id, at: [x, y], label: p.label, color: p.color ?? 'ink', draggable: !!p.draggable, on }
  })
  const pointById = new Map(points.filter((p) => p.id).map((p) => [p.id!, p]))
  const fields = c.fields.map((f, i) => {
    const s = spec.fields![i]
    if (f.g) {
      const g = (x: number, y: number) => f.g!({ ...params, x, y })
      const sign = s.descent ? -1 : 1
      return { at: ([x, y]: V2): V2 => { const d = gradient(g, x, y); return [sign * d[0], sign * d[1]] }, level: g }
    }
    return { at: ([x, y]: V2): V2 => [f.dx!({ ...params, x, y }), f.dy!({ ...params, x, y })] }
  })
  const descents = c.descents.map((d, i) => {
    const s = spec.descents![i]
    const start = pointById.get(s.from)
    if (!start) return []
    const rate = val(d.rate)
    const f = (x: number, y: number) => d.f({ ...params, x, y })
    const path: V2[] = [[...start.at]]
    let [x, y] = start.at
    for (let k = 0; k < s.steps; k++) {
      if (start.on) {
        x = x - rate * slope((u) => f(u, 0), x)
        y = f(x, 0)
      } else {
        const gr = gradient(f, x, y)
        x -= rate * gr[0]
        y -= rate * gr[1]
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) break
      path.push([x, y])
    }
    return path
  })
  return {
    spec, params, plotById, points, fields, descents,
    fn: (i) => fns[i] ?? null,
    xy: (i) => xys[i] ?? null,
    vectors: c.vectors.map((v) => ({ from: [val(v.from[0]), val(v.from[1])], to: [val(v.to[0]), val(v.to[1])] })),
  }
}

/** The x of a function plot's tangent: a number, or the current x of the point it names. */
export function tangentX(plot: GraphPlot, r: Resolved): number | null {
  if (plot.kind !== 'function' || plot.tangentAt === undefined) return null
  if (typeof plot.tangentAt === 'number') return plot.tangentAt
  return r.points.find((p) => p.id === plot.tangentAt)?.at[0] ?? null
}

/** Where things sit in a graph card, in board units: the title row, the plot, the slider rows. */
export const GRAPH_LAYOUT = { pad: 12, title: 36, slider: 36 }
export function graphLayout(spec: GraphSpec, w: number, h: number) {
  const { pad, title, slider } = GRAPH_LAYOUT
  const top = spec.title ? title : pad
  const sliders = (spec.params?.length ?? 0) * slider
  return {
    title: spec.title ? { x: pad + 4, y: 0, w: w - 2 * pad, h: title } : null,
    plot: { x: pad, y: top, w: Math.max(40, w - 2 * pad), h: Math.max(40, h - top - pad - sliders) },
    sliders: sliders ? { x: pad + 4, y: h - pad - sliders, w: w - 2 * pad - 8, h: sliders } : null,
  }
}

/** A tick spacing near span / target that is 1, 2 or 5 times a power of ten. */
export function niceStep(span: number, target = 6) {
  const raw = span / target
  const p = 10 ** Math.floor(Math.log10(raw))
  const m = raw / p
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p
}

/** Level-curve segments of f over a box, by marching squares on an n × n grid. */
export function contourSegments(f: (x: number, y: number) => number, xr: V2, yr: V2, levels: number[], n = 48): V2[][] {
  const dx = (xr[1] - xr[0]) / n, dy = (yr[1] - yr[0]) / n
  const v: number[][] = []
  for (let i = 0; i <= n; i++) {
    v.push([])
    for (let j = 0; j <= n; j++) v[i].push(f(xr[0] + i * dx, yr[0] + j * dy))
  }
  const segs: V2[][] = []
  for (const L of levels) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const c = [v[i][j], v[i + 1][j], v[i + 1][j + 1], v[i][j + 1]]
        const pts: V2[] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]]
        const cross: V2[] = []
        for (let k = 0; k < 4; k++) {
          const a = c[k], b = c[(k + 1) % 4]
          if (!Number.isFinite(a) || !Number.isFinite(b) || (a < L) === (b < L)) continue
          const t = (L - a) / (b - a)
          const [pi, pj] = pts[k], [qi, qj] = pts[(k + 1) % 4]
          cross.push([xr[0] + (pi + t * (qi - pi)) * dx, yr[0] + (pj + t * (qj - pj)) * dy])
        }
        if (cross.length === 2) segs.push(cross)
        else if (cross.length === 4) segs.push([cross[0], cross[1]], [cross[2], cross[3]])
      }
    }
  }
  return segs
}

/** 8 levels spread over the values f takes in the box, denser near the minimum (a loss bowl reads as rings). */
export function autoLevels(f: (x: number, y: number) => number, xr: V2, yr: V2): number[] {
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
    const z = f(xr[0] + ((xr[1] - xr[0]) * i) / 20, yr[0] + ((yr[1] - yr[0]) * j) / 20)
    if (Number.isFinite(z)) { lo = Math.min(lo, z); hi = Math.max(hi, z) }
  }
  if (!(hi > lo)) return []
  return Array.from({ length: 8 }, (_, k) => lo + (hi - lo) * ((k + 1) / 9) ** 2)
}
