// A graph on the board: a declarative spec, never code. The page draws it with Mafs (renderer/embeds/GraphView.tsx); every
// expression in it is checked and compiled by mathExpr.ts. One schema serves the page (what it draws), the agent tools
// (board_graph refuses an invalid spec with the reasons) and the planner (a plan node's graph).
import { z } from 'zod'
import { compileExpr, isParamName } from './mathExpr'

/** The friday colours a graph may use; the page maps each to a design token, so both themes read. */
export const GRAPH_COLORS = ['blue', 'red', 'orange', 'green', 'purple', 'gray', 'ink'] as const
const Color = z.enum(GRAPH_COLORS)
const Style = z.enum(['solid', 'dashed'])
const num = z.number().finite()
const Range = z.tuple([num, num]).refine(([a, b]) => a < b, 'the first number must be less than the second')
const Expr = z.string().trim().min(1).max(300)
const NumOrExpr = z.union([num, Expr])
const Id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/, 'ids are 1-32 letters, digits, - or _, starting with a letter')
const Tex = z.string().max(200).describe('TeX, drawn with KaTeX: "e^x", "\\sigma(x)", "f\'(x)".')

const FunctionPlot = z.object({
  kind: z.literal('function'),
  id: Id.optional().describe('Name it to put a point on it (points[].on) or a tangent at a point.'),
  y: Expr.describe('y as a function of x and the sliders: "e^x", "1 / (1 + e^-x)", "a*x^2 + b". Functions: sin cos tan exp log sqrt abs min max sigmoid relu softplus gelu tanh, and more.'),
  domain: Range.optional().describe('x range to draw over. Default: the whole x range.'),
  color: Color.optional(),
  style: Style.optional(),
  label: Tex.optional(),
  derivative: z.union([z.boolean(), z.object({ color: Color.optional(), label: Tex.optional() })]).optional().describe('Also draw f\'(x), dashed. friday computes it.'),
  tangentAt: z.union([num, Id]).optional().describe('Draw the tangent line at this x, or at the x of the point with this id (it follows a dragged point).'),
})

const ParametricPlot = z.object({
  kind: z.literal('parametric'),
  id: Id.optional(),
  x: Expr.describe('x as a function of t and the sliders.'),
  y: Expr.describe('y as a function of t and the sliders.'),
  t: Range,
  color: Color.optional(),
  style: Style.optional(),
  label: Tex.optional(),
})

const SeriesPlot = z.object({
  kind: z.literal('series'),
  id: Id.optional(),
  y: z.array(num).min(2).max(5000).describe('The values, e.g. a loss per step.'),
  x: z.array(num).min(2).max(5000).optional().describe('One x per value. Default: 0, 1, 2, …'),
  color: Color.optional(),
  style: Style.optional(),
  label: Tex.optional(),
  dots: z.boolean().optional().describe('Also mark each value with a dot.'),
})

const Plot = z.discriminatedUnion('kind', [FunctionPlot, ParametricPlot, SeriesPlot])

const Param = z.object({
  name: z.string().refine(isParamName, 'a slider name is a letter, then letters, digits or _ (not x, y, t, e, pi or a function name)'),
  label: Tex.optional().describe('Default: the name.'),
  min: num,
  max: num,
  step: z.number().positive().finite().optional(),
  value: num,
})

const Point = z.object({
  id: Id.optional(),
  x: NumOrExpr,
  y: NumOrExpr.optional().describe('Leave out when the point is on a function plot (on).'),
  on: Id.optional().describe('The id of a function plot: the point sits on the curve, y = f(x), and a drag moves it along the curve.'),
  draggable: z.boolean().optional().describe('The person can drag it while the graph is focused. Its place is saved.'),
  label: Tex.optional().describe('TeX, e.g. "(1, e)". Use "auto" for its live coordinates.'),
  color: Color.optional(),
})

const Line = z.object({
  x: num.optional().describe('A vertical line at this x.'),
  y: num.optional().describe('A horizontal line at this y (an asymptote: style dashed).'),
  through: z.tuple([z.tuple([num, num]), z.tuple([num, num])]).optional().describe('An infinite line through two points.'),
  segment: z.tuple([z.tuple([num, num]), z.tuple([num, num])]).optional().describe('A segment between two points.'),
  style: Style.optional(),
  color: Color.optional(),
  label: Tex.optional(),
})

const Vector = z.object({
  from: z.tuple([NumOrExpr, NumOrExpr]).optional().describe('Default: the origin.'),
  to: z.tuple([NumOrExpr, NumOrExpr]),
  color: Color.optional(),
  label: Tex.optional(),
})

const Field = z.object({
  dx: Expr.optional().describe('The x part, a function of x, y and the sliders.'),
  dy: Expr.optional(),
  gradient: Expr.optional().describe('Instead of dx, dy: a function of x and y; friday draws its gradient (or the descent direction, -gradient).'),
  descent: z.boolean().optional().describe('With gradient: draw -∇f, the way gradient descent steps.'),
  contours: z.union([z.boolean(), z.array(num).max(20)]).optional().describe('With gradient: draw level curves of f (true: 8 levels, or the levels given).'),
  step: z.number().positive().finite().optional().describe('Grid spacing of the arrows, in graph units.'),
  color: Color.optional(),
})

const Descent = z.object({
  f: Expr.describe('The loss: a function of x (1D, on a curve) or of x and y (2D, on a contour).'),
  from: Id.describe('The id of a draggable point where descent starts.'),
  rate: NumOrExpr.describe('The learning rate: a number or a slider name.'),
  steps: z.number().int().min(1).max(200).default(20),
  color: Color.optional(),
})

export const GraphSpecShape = z.object({
  title: z.string().trim().max(120).optional().describe('Plain text; $…$ is maths.'),
  x: Range.describe('The x range shown, e.g. [-3, 3].'),
  y: Range.describe('The y range shown.'),
  params: z.array(Param).max(6).optional().describe('Sliders. Each name is a variable every expression may use.'),
  plots: z.array(Plot).max(12).optional(),
  points: z.array(Point).max(24).optional(),
  lines: z.array(Line).max(12).optional().describe('Lines and asymptotes.'),
  vectors: z.array(Vector).max(12).optional(),
  fields: z.array(Field).max(2).optional().describe('Vector fields, e.g. a gradient field.'),
  descents: z.array(Descent).max(2).optional().describe('Gradient descent paths from a draggable start point.'),
  grid: z.boolean().optional().describe('Default true.'),
})

export type GraphSpec = z.infer<typeof GraphSpecShape>
export type GraphPlot = z.infer<typeof Plot>
export type GraphColor = (typeof GRAPH_COLORS)[number]

/** What the person changed in a graph, saved with the element: slider values and dragged points, by name and id. */
export interface GraphState {
  params?: Record<string, number>
  points?: Record<string, [number, number]>
}

/**
 * The checks a schema cannot say: ids, references, slider ranges, and every expression compiled with its variables.
 * They run only on a spec whose shape is right, so they can read every field.
 */
function graphProblems(s: GraphSpec): string[] {
  const out: string[] = []
  const issue = (path: (string | number)[], message: string) => out.push(path.join('.') + ': ' + message)
  const params = s.params ?? []
  const names = params.map((p) => p.name)
  params.forEach((p, i) => {
    if (names.indexOf(p.name) !== i) issue(['params', i], 'two sliders are named ' + p.name)
    if (!(p.min < p.max)) issue(['params', i], 'min must be less than max')
    else if (p.value < p.min || p.value > p.max) issue(['params', i, 'value'], 'value must be between min and max')
  })
  const check = (path: (string | number)[], text: string | number | undefined, vars: string[]) => {
    if (typeof text !== 'string') return
    const r = compileExpr(text, [...vars, ...names])
    if (!r.ok) issue(path, r.error)
  }
  const ids = new Map<string, string>()
  const claim = (id: string | undefined, kind: string, path: (string | number)[]) => {
    if (!id) return
    if (ids.has(id)) issue(path, 'the id ' + id + ' is used twice')
    ids.set(id, kind)
  }
  ;(s.plots ?? []).forEach((p, i) => {
    claim(p.id, p.kind, ['plots', i, 'id'])
    if (p.kind === 'function') check(['plots', i, 'y'], p.y, ['x'])
    if (p.kind === 'parametric') { check(['plots', i, 'x'], p.x, ['t']); check(['plots', i, 'y'], p.y, ['t']) }
    if (p.kind === 'series' && p.x && p.x.length !== p.y.length) issue(['plots', i, 'x'], 'x needs one value per y')
  })
  ;(s.points ?? []).forEach((p, i) => {
    claim(p.id, 'point', ['points', i, 'id'])
    check(['points', i, 'x'], p.x, [])
    check(['points', i, 'y'], p.y, [])
    if (p.on && ids.get(p.on) !== 'function') issue(['points', i, 'on'], 'on must name a function plot (kind function, with an id) listed before it')
    if (!p.on && p.y === undefined) issue(['points', i, 'y'], 'y is required unless the point is on a function plot')
    if (p.draggable && (typeof p.x !== 'number' || (!p.on && typeof p.y !== 'number'))) issue(['points', i], 'a draggable point needs numbers for x and y, not expressions')
    if (p.draggable && !p.id) issue(['points', i, 'id'], 'a draggable point needs an id, so its place can be saved')
  })
  ;(s.plots ?? []).forEach((p, i) => {
    if (p.kind === 'function' && typeof p.tangentAt === 'string' && ids.get(p.tangentAt) !== 'point') issue(['plots', i, 'tangentAt'], 'tangentAt must be an x or the id of a point')
  })
  ;(s.lines ?? []).forEach((l, i) => {
    const given = [l.x !== undefined, l.y !== undefined, !!l.through, !!l.segment].filter(Boolean).length
    if (given !== 1) issue(['lines', i], 'give exactly one of x, y, through or segment')
  })
  ;(s.vectors ?? []).forEach((v, i) => {
    for (const [k, part] of [['from', v.from], ['to', v.to]] as const) part?.forEach((c, j) => check(['vectors', i, k, j], c, []))
  })
  ;(s.fields ?? []).forEach((f, i) => {
    if (f.gradient) check(['fields', i, 'gradient'], f.gradient, ['x', 'y'])
    else if (f.dx && f.dy) { check(['fields', i, 'dx'], f.dx, ['x', 'y']); check(['fields', i, 'dy'], f.dy, ['x', 'y']) }
    else issue(['fields', i], 'give gradient, or both dx and dy')
    if (f.contours && !f.gradient) issue(['fields', i, 'contours'], 'contours need gradient (the function to draw levels of)')
  })
  ;(s.descents ?? []).forEach((d, i) => {
    check(['descents', i, 'f'], d.f, ['x', 'y'])
    check(['descents', i, 'rate'], d.rate, [])
    if (ids.get(d.from) !== 'point') issue(['descents', i, 'from'], 'from must be the id of a point')
  })
  return out
}

/** JSON Schema of a graph spec, for the tool descriptions and the planner. */
export const GRAPH_JSON_SCHEMA = z.toJSONSchema(GraphSpecShape, { io: 'input' })

/** A spec from a model or a file: the spec, or the problems in a form a model can fix. */
export function parseGraphSpec(raw: unknown): { ok: true; spec: GraphSpec } | { ok: false; errors: string[] } {
  const r = GraphSpecShape.safeParse(raw)
  if (!r.success) return { ok: false, errors: r.error.issues.slice(0, 20).map((i) => (i.path.length ? i.path.join('.') + ': ' : '') + i.message) }
  const problems = graphProblems(r.data)
  return problems.length ? { ok: false, errors: problems.slice(0, 20) } : { ok: true, spec: r.data }
}

/** The size a new graph gets on the board, in board units: a 4:3 card, plus a row per slider. */
export function graphSize(spec: GraphSpec): { width: number; height: number } {
  return { width: 480, height: 360 + (spec.title ? 36 : 0) + (spec.params?.length ?? 0) * 36 }
}
