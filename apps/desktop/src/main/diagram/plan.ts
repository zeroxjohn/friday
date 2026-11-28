// A diagram plan: what the planner decides (sections, boxes, arrows, groups, pictures, words) and nothing about where
// things go. The layout engine (layout.ts) turns a plan into board elements with the spacing rules guaranteed, so the
// model never places a box by numbers. The rules come from the friday-diagramming skill: one story, a name and at most
// a short subtitle per box, the longer text beside the box, colour by role, dashes for what is not built, and a small
// picture of the concept itself for most explainer boxes.
import { z } from 'zod'
import { GraphSpecShape, parseGraphSpec } from '../../shared/graphSpec'
import { MatrixSpecShape, parseMatrixSpec } from '../../shared/matrixSpec'

const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/i, 'ids are 1-40 letters, digits, - or _')
const short = (max: number) => z.string().trim().min(1).max(max)

/** Colour by role (skill: Explainers, layout): one tint per role, used the same way on every board. */
export const NODE_ROLES = ['mechanism', 'key', 'build', 'cost', 'plain', 'accent', 'future'] as const

/** Boxes in one section: room for a whole decision tree (13 boxes in the restaurant example), so no tree is cut in two. */
export const SECTION_MAX = 16

/**
 * How a section shows its content (handoffs/explainer-formats.md). map, boxes joined by arrows, is friday's signature
 * and the default; the others are for content whose shape is not a graph: an order, a comparison, a time line, a loop,
 * one term, or a list. Each format draws its own order, so only a map section has edges.
 */
export const SECTION_FORMATS = ['map', 'steps', 'compare', 'timeline', 'cycle', 'card', 'bullets'] as const
export type SectionFormat = (typeof SECTION_FORMATS)[number]
/** Boxes per section, by format: [fewest, most]. */
export const FORMAT_SIZE: Record<SectionFormat, [number, number]> = { map: [1, SECTION_MAX], steps: [2, 10], compare: [2, 4], timeline: [2, 8], cycle: [3, 6], card: [1, 4], bullets: [2, 10] }
/** Formats that draw a node's picture, graph or matrix beside it. */
const PICTURE_FORMATS: readonly SectionFormat[] = ['map', 'steps', 'card']

const nums = (min: number, max: number) => z.array(z.number().finite()).min(min).max(max)

/**
 * The small concept pictures from the skill's "Show it, don't only say it" list. Each draws the real structure with
 * small real values; numbers that follow from others (a dot product's sum, softmax percentages) are computed by the
 * layout engine, so the picture can never disagree with its own arithmetic.
 */
export const Picture = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('token'), pieces: z.array(short(12)).min(1).max(5), ids: z.array(z.number().int()).min(1).max(5) })
    .describe('A word split into coloured chips, then its token ids: pieces ["eat", "ing"], ids [1203, 278].'),
  z.object({ kind: z.literal('vector'), rows: z.array(z.object({ label: short(12), values: nums(2, 6) })).min(1).max(3) })
    .describe('Rows of cells: an embedding [0.2, -1.1, 0.7]; two similar words get similar rows.'),
  z.object({ kind: z.literal('network'), layers: z.array(z.number().int().min(1).max(5)).min(2).max(4) })
    .describe('A node network with weighted lines, e.g. layers [3, 4, 2]: 3 inputs, 4 hidden, 2 outputs.'),
  z.object({ kind: z.literal('dot'), a: nums(2, 4), b: nums(2, 4) })
    .describe('Two vectors side by side; each pair is multiplied, then summed into one number. a and b have one length.'),
  z.object({ kind: z.literal('bars'), scores: nums(2, 5), labels: z.array(short(10)).max(5).optional() })
    .describe('Softmax: the scores as bars, then the percentages (computed) that add up to 100%.'),
  z.object({ kind: z.literal('loop'), steps: z.array(short(14)).min(3).max(5), losses: nums(2, 6).optional() })
    .describe('A cycle of steps, e.g. predict → loss → gradient → update, and the loss going down.'),
  z.object({ kind: z.literal('grid'), tokens: z.array(short(8)).min(2).max(5), scores: z.array(nums(2, 5)).min(2).max(5) })
    .describe('Attention: a token-by-token grid of scores in [0, 1], the strongest cell darkest. scores is tokens × tokens.'),
])
export type Picture = z.infer<typeof Picture>

/**
 * The text an explainer box carries beside it (friday-diagramming, Explainers: "Box, side text, more"). The box keeps a
 * short name; the side text keeps the meaning: a standard definition with its source, the mechanism in 3 to 6 short
 * sentences, and the worked example with its real numbers. What does not fit these limits is left out of the board.
 */
export const TEXT_LIMITS = { definition: 360, source: 80, sentence: 180, sentencesMin: 3, sentencesMax: 6, example: 420, note: 220 } as const

export const Definition = z.object({
  text: short(TEXT_LIMITS.definition).describe('The standard definition of the term, in the wording a textbook or Wikipedia uses. Quote it, or keep its meaning exactly.'),
  source: short(TEXT_LIMITS.source).describe('Where the wording comes from, specific enough to look up: "Wikipedia: Information gain (decision tree)", "AIMA 4e, slide 16".'),
})

export const PlanNode = z.object({
  id,
  label: short(40).describe('The name: a few words.'),
  subtitle: short(48).optional().describe('At most one short line under the name.'),
  role: z.enum(NODE_ROLES).default('plain').describe(
    'mechanism: how it works (blue tint). key: the idea to remember (yellow). build: how it is built or used (green). ' +
    'cost: a cost or failure (red). accent: the one part that matters most. future: not built yet or optional (dashed, muted). plain: none.'),
  shape: z.enum(['rectangle', 'ellipse', 'diamond']).default('rectangle'),
  definition: Definition.optional().describe('Explainers: the term\'s standard definition and its source, shown first in the text beside the box.'),
  explain: z.array(short(TEXT_LIMITS.sentence)).min(TEXT_LIMITS.sentencesMin).max(TEXT_LIMITS.sentencesMax).optional().describe(
    'Explainers: how it works and why, in 3 to 6 ASD-STE100 sentences (one idea each, the active voice). Keep the whole mechanism: the conditions, the steps and the reason.'),
  example: short(TEXT_LIMITS.example).optional().describe('Explainers: the worked example with its real numbers, every step shown: "Patrons: Remainder = (2/12)·0 + (4/12)·0 + (6/12)·0.918 = 0.459, so Gain = 1 − 0.459 = 0.541 bits."'),
  note: short(TEXT_LIMITS.note).optional().describe('A short line beside a box that needs no definition, such as a tree leaf or a plain graph box. An explainer concept uses definition, explain and example instead.'),
  picture: Picture.optional(),
  when: short(24).optional().describe('timeline sections only: the date or time of the event, "1986", "step 3", "t = 0 ms".'),
  cells: z.array(short(160)).min(2).max(6).optional().describe('compare sections only: this option\'s value for each of the section\'s aspects, in the same order.'),
  graph: GraphSpecShape.optional().describe('Instead of a picture: a live, interactive graph beside the box (the board_graph spec). For a function, a curve, a derivative, a loss or gradient descent.'),
  matrix: MatrixSpecShape.optional().describe('Instead of a picture: a heatmap beside the box (the board_matrix spec). For weights, attention scores, a confusion matrix.'),
})
export type PlanNode = z.infer<typeof PlanNode>

export const PlanSection = z.object({
  id,
  title: short(60).optional().describe('A numbered header that says what the section answers: "0 · What is a token?". Omit for a plain graph.'),
  format: z.enum(SECTION_FORMATS).default('map').describe(
    'map: boxes joined by arrows (relations, a system, a tree, a pipeline). steps: a numbered procedure or worked example, one node per step. ' +
    'compare: 2 to 4 options (the nodes) against the same aspects, as a table. timeline: events in time order, each with when. ' +
    'cycle: 3 to 6 stages that repeat, drawn as a loop. card: one key term per node, its definition, explanation and example on one card. ' +
    'bullets: facts, reasons or questions with no order and no relations, as a list.'),
  lead: short(400).optional().describe('A short paragraph above the section\'s body: the one idea the section shows. With format bullets it makes "a paragraph, then bullets".'),
  aspects: z.array(short(32)).min(2).max(6).optional().describe('compare sections only: the row names, such as "Reads tokens", "Speed", "Long range".'),
  nodes: z.array(PlanNode).min(1).max(SECTION_MAX).describe('A tree or a flow stays in one section: arrows cannot join two sections.'),
})

export const PlanEdge = z.object({
  from: id,
  to: id,
  label: short(24).optional(),
  dashed: z.boolean().optional().describe('An optional or future connection.'),
})

export const PlanGroup = z.object({
  id,
  label: short(32),
  nodes: z.array(id).min(2).max(8).describe('Node ids of one section that belong together; they get a tinted tile.'),
})

/** An explainer's runnable example: a notebook card friday puts beside the drawing (board_layout), unrun, for the person. */
export const PlanNotebook = z.object({
  title: short(80).describe('A few words, e.g. "Gradient descent in numpy".'),
  cells: z.array(z.object({
    type: z.enum(['code', 'markdown']).default('code'),
    source: z.string().trim().min(1).max(2000).describe('A short cell: a few lines of Python, or a line of Markdown.'),
  })).min(1).max(8).describe('In order: imports, the data, the algorithm, a plot. Each cell short and runnable after the ones before it.'),
})

const PlanShape = z.object({
  title: short(80).optional().describe('The board headline: the one story, in a few words.'),
  data: short(240).optional().describe('An operation on the person\'s data: where every number comes from and the true sizes, one line under the title: ' +
    '"makemore names.txt: first 6 of 228146 rows; W = torch.randn((27,27), seed 2147483647)". Copy it from the request; never make it up.'),
  layout: z.enum(['flow', 'network']).default('flow').describe(
    'flow: layered, the arrows run top to bottom (chains, pipelines, explainers). network: no main direction, e.g. a fully connected graph.'),
  directed: z.boolean().default(true).describe('false: the edges are plain lines with no arrowheads (an undirected graph).'),
  sections: z.array(PlanSection).min(1).max(8),
  edges: z.array(PlanEdge).max(60).default([]),
  groups: z.array(PlanGroup).max(12).default([]),
  notebook: PlanNotebook.optional().describe('Optional: a notebook of runnable Python beside the drawing, when the concept is an algorithm or a numeric example the person can run.'),
})

/** The plan, with the checks a schema cannot say: unique ids, edges and groups that name real nodes in one section. */
export const DiagramPlan = PlanShape.superRefine((p, ctx) => {
  const section = new Map<string, string>()
  const seen = new Set<string>()
  for (const s of p.sections) {
    const [fewest, most] = FORMAT_SIZE[s.format]
    if (s.nodes.length < fewest || s.nodes.length > most) ctx.addIssue({ code: 'custom', message: s.id + ': a ' + s.format + ' section has ' + fewest + ' to ' + most + ' nodes (' + s.nodes.length + ')', path: ['sections', s.id] })
    if (s.format === 'compare' && !s.aspects) ctx.addIssue({ code: 'custom', message: s.id + ': a compare section needs aspects (the row names)', path: ['sections', s.id] })
    if (s.format !== 'compare' && s.aspects) ctx.addIssue({ code: 'custom', message: s.id + ': aspects are for compare sections only', path: ['sections', s.id] })
    if (seen.has(s.id)) ctx.addIssue({ code: 'custom', message: 'duplicate id ' + s.id, path: ['sections'] })
    seen.add(s.id)
    for (const n of s.nodes) {
      if (seen.has(n.id)) ctx.addIssue({ code: 'custom', message: 'duplicate id ' + n.id, path: ['sections', s.id] })
      seen.add(n.id)
      section.set(n.id, s.id)
      const pic = n.picture
      const at = ['sections', s.id, n.id]
      if (s.format === 'compare') {
        if (n.cells?.length !== s.aspects?.length) ctx.addIssue({ code: 'custom', message: n.id + ': a compare option needs one cell per aspect (' + (s.aspects?.length ?? 0) + ')', path: at })
        if (n.definition || n.explain || n.example || n.note) ctx.addIssue({ code: 'custom', message: n.id + ': a compare option keeps its text in cells, not definition, explain, example or note', path: at })
      } else if (n.cells) ctx.addIssue({ code: 'custom', message: n.id + ': cells are for compare sections only', path: at })
      if (s.format === 'timeline' && !n.when) ctx.addIssue({ code: 'custom', message: n.id + ': a timeline event needs when', path: at })
      if (s.format !== 'timeline' && n.when) ctx.addIssue({ code: 'custom', message: n.id + ': when is for timeline sections only', path: at })
      if ((n.picture || n.graph || n.matrix) && !PICTURE_FORMATS.includes(s.format)) ctx.addIssue({ code: 'custom', message: n.id + ': a ' + s.format + ' section draws no picture, graph or matrix; use map, steps or card for that section', path: at })
      if (n.note && (n.definition || n.explain || n.example)) ctx.addIssue({ code: 'custom', message: n.id + ': give note or definition/explain/example, not both: put the note\'s words into explain or example', path: at })
      if ([n.picture, n.graph, n.matrix].filter(Boolean).length > 1) ctx.addIssue({ code: 'custom', message: n.id + ': give one of picture, graph or matrix', path: at })
      if (n.graph) { const g = parseGraphSpec(n.graph); if (!g.ok) for (const e of g.errors) ctx.addIssue({ code: 'custom', message: n.id + '.graph.' + e, path: at }) }
      if (n.matrix) { const m = parseMatrixSpec(n.matrix); if (!m.ok) for (const e of m.errors) ctx.addIssue({ code: 'custom', message: n.id + '.matrix.' + e, path: at }) }
      if (pic?.kind === 'dot' && pic.a.length !== pic.b.length) ctx.addIssue({ code: 'custom', message: n.id + ': a and b need one length', path: ['sections', s.id, n.id] })
      if (pic?.kind === 'token' && pic.ids.length !== pic.pieces.length) ctx.addIssue({ code: 'custom', message: n.id + ': one id per piece', path: ['sections', s.id, n.id] })
      if (pic?.kind === 'grid' && (pic.scores.length !== pic.tokens.length || pic.scores.some((r) => r.length !== pic.tokens.length))) {
        ctx.addIssue({ code: 'custom', message: n.id + ': scores is tokens × tokens', path: ['sections', s.id, n.id] })
      }
      if (pic?.kind === 'bars' && pic.labels && pic.labels.length !== pic.scores.length) ctx.addIssue({ code: 'custom', message: n.id + ': one label per score', path: ['sections', s.id, n.id] })
    }
  }
  const total = p.sections.reduce((k, s) => k + s.nodes.length, 0)
  if (total > 40) ctx.addIssue({ code: 'custom', message: 'at most 40 boxes in one plan (' + total + ')', path: ['sections'] })
  for (const [i, e] of p.edges.entries()) {
    for (const end of [e.from, e.to]) if (!section.has(end)) ctx.addIssue({ code: 'custom', message: 'edge ' + i + ' names no node: ' + end, path: ['edges', i] })
    if (e.from === e.to) ctx.addIssue({ code: 'custom', message: 'edge ' + i + ' joins a node to itself', path: ['edges', i] })
    const home = p.sections.find((s) => s.id === section.get(e.from))
    if (home && home.format !== 'map' && section.get(e.to) === home.id) ctx.addIssue({ code: 'custom', message: 'edge ' + i + ' is in ' + home.id + ', a ' + home.format + ' section: it draws its own order from the order of its nodes, so remove the edge', path: ['edges', i] })
    if (section.has(e.from) && section.has(e.to) && section.get(e.from) !== section.get(e.to)) {
      ctx.addIssue({ code: 'custom', message: 'edge ' + i + ' joins two sections; arrows stay inside one section. Put both boxes in one section (up to ' + SECTION_MAX + ' boxes), or say the link in a note', path: ['edges', i] })
    }
  }
  for (const [i, g] of p.groups.entries()) {
    if (seen.has(g.id)) ctx.addIssue({ code: 'custom', message: 'duplicate id ' + g.id, path: ['groups', i] })
    const homes = new Set(g.nodes.map((n) => section.get(n)))
    if (g.nodes.some((n) => !section.has(n))) ctx.addIssue({ code: 'custom', message: 'group ' + g.id + ' names a node that is not in the plan', path: ['groups', i] })
    else if (homes.size > 1) ctx.addIssue({ code: 'custom', message: 'group ' + g.id + ' spans sections', path: ['groups', i] })
    else if (p.sections.find((s) => homes.has(s.id))?.format !== 'map') ctx.addIssue({ code: 'custom', message: 'group ' + g.id + ': groups are for map sections only', path: ['groups', i] })
  }
  const grouped = p.groups.flatMap((g) => g.nodes)
  if (new Set(grouped).size !== grouped.length) ctx.addIssue({ code: 'custom', message: 'a node is in two groups', path: ['groups'] })
})
export type DiagramPlan = z.infer<typeof DiagramPlan>

/** The plan's JSON Schema, for the planner's prompt and for outside agents. */
export const PLAN_JSON_SCHEMA = z.toJSONSchema(PlanShape, { io: 'input' })

/** A plan from a model's tool call: the plan, or the problems in a form the model can fix. */
export function parsePlan(raw: unknown): { ok: true; plan: DiagramPlan } | { ok: false; errors: string[] } {
  const r = DiagramPlan.safeParse(raw)
  if (r.success) return { ok: true, plan: r.data }
  return { ok: false, errors: r.error.issues.slice(0, 20).map((i) => (i.path.length ? i.path.join('.') + ': ' : '') + i.message) }
}
