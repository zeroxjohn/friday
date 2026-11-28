// The layout engine: a diagram plan (plan.ts) in, board elements out, with friday's spacing rules guaranteed rather than
// hoped for. The model decides what to draw; this decides where. Every result is checked with the same layout check an
// agent's patch gets (coordinator/lint.ts: 40-unit gaps, 24-unit insets, bound arrows clear of other shapes, no
// overlaps), and a result that fails is laid out again with more room, so what comes out has passed the check.
//
// Why elkjs, not dagre: a plan has groups and sections inside each other, and ELK lays out compound graphs natively
// (hierarchyHandling INCLUDE_CHILDREN, a padding per group), routes edges orthogonally around boxes (edgeNode spacing),
// and takes fixed ports, so arrows leave and enter the box itself, not the note or picture beside it. dagre has
// clusters but no padding per cluster, no edge routing that keeps clear of boxes and no ports. elkjs is the Eclipse
// Layout Kernel compiled to JS (EPL-2.0), runs in the main process with no worker, and is deterministic.
import ELK from 'elkjs/lib/elk.bundled.js'
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs/lib/elk-api'
import { placeArrows } from '../coordinator/arrows'
import { lintLayout } from '../coordinator/lint'
import { normalizeElement } from '../coordinator/elements'
import type { DiagramPlan, PlanNode } from './plan'
import { drawPicture, type Drawn } from './pictures'
import { graphSize } from '../../shared/graphSpec'
import { matrixSize } from '../../shared/matrixSpec'
import { FORMAT_LAYOUT } from './formats'

export type El = Record<string, unknown>
type Box = { x: number; y: number; w: number; h: number }

/** The spacing the engine lays out with. Each is more than the check's minimum, so a re-measure with real fonts keeps it. */
export const SPACE = { gap: 40, inset: 24, beside: 56, between: 72, edges: 28, sectionPad: 48, sections: 96, maxRow: 3 }
export const INK = '#1e1e1e'
export const MUTED = '#6b6b6b'
const TILE = '#f7f7f4'
const ATTEMPTS = 6
/** Font sizes of the text the engine writes beside the boxes. A note is read at fit zoom, so it is as big as a box label. */
export const FONT = { note: 20, edgeLabel: 18, group: 20 }

/** Colour by role (friday-diagramming, Explainers): one tint per role, Square Blue only for the accent. */
export const ROLE_LOOK: Record<PlanNode['role'], El> = {
  mechanism: { backgroundColor: '#a5d8ff', strokeColor: '#1971c2' },
  key: { backgroundColor: '#ffec99', strokeColor: '#f08c00' },
  build: { backgroundColor: '#b2f2bb', strokeColor: '#2f9e44' },
  cost: { backgroundColor: '#ffc9c9', strokeColor: '#e03131' },
  plain: { backgroundColor: '#ffffff', strokeColor: INK },
  accent: { backgroundColor: '#a5d8ff', strokeColor: '#004bff', strokeWidth: 3 },
  future: { backgroundColor: 'transparent', strokeColor: '#9b9b96', strokeStyle: 'dashed' },
}

/** A box label wrapped the way the check and the page wrap it (lint.ts placeLabel, canvas/boundText.ts). */
export function wrap(text: string, perLine: number): string[] {
  return text.split('\n').flatMap((para) => {
    const out: string[] = []
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word
      if (next.length <= perLine || !line) line = next
      else { out.push(line); line = word }
    }
    return [...out, line]
  })
}

/** A box big enough for its label with room to spare: the check's estimate is 0.58 em a letter, the engine plans for 0.62. */
export function cardSize(node: PlanNode) {
  const fs = 20
  const k = node.shape === 'ellipse' ? Math.SQRT1_2 : node.shape === 'diamond' ? 0.5 : 1
  const text = node.label + (node.subtitle ? '\n' + node.subtitle : '')
  const longest = Math.max(...text.split('\n').map((l) => l.length))
  let w = Math.min(300, Math.max(168, Math.ceil(longest * fs * 0.62) + 2 * SPACE.inset + 26)) / k
  const lines = () => wrap(text, Math.max(1, Math.floor((w * k - 10) / (fs * 0.58))))
  const widest = (ls: string[]) => Math.max(...ls.map((l) => l.length)) * fs * 0.62
  // a wider box wraps fewer lines, and a longer line needs a wider box: settle in a few steps
  for (let i = 0; i < 6 && (w * k - widest(lines())) / 2 < SPACE.inset + 6; i++) w = (widest(lines()) + 2 * (SPACE.inset + 6)) / k
  const h = Math.max(80, Math.ceil(lines().length * fs * 1.25) + 2 * SPACE.inset + 16) / (k === 1 ? 1 : k)
  return { w: Math.ceil(w), h: Math.ceil(h), text }
}

interface Unit { id: string; node: PlanNode; w: number; h: number; card: Box; parts: El[] }

/** What sits beside a box: its concept picture (board shapes), or a live graph or matrix (one element each). */
export function besideOf(node: PlanNode, cardId: string): Drawn | null {
  if (node.picture) return drawPicture(node.picture, cardId + '-pic')
  if (node.graph) { const s = graphSize(node.graph); return { w: s.width, h: s.height, els: [{ id: cardId + '-graph', type: 'graph', x: 0, y: 0, ...s, spec: node.graph }] } }
  if (node.matrix) { const s = matrixSize(node.matrix); return { w: s.width, h: s.height, els: [{ id: cardId + '-matrix', type: 'matrix', x: 0, y: 0, ...s, spec: node.matrix }] } }
  return null
}

/**
 * The text beside a box. A note is one short muted line. An explainer's side text is the definition with its source,
 * then the explanation, then the worked example, as one block in ink, wrapped wider than a note so it reads as prose.
 */
export function sideText(node: PlanNode): { text: string; perLine: number; color: string } | null {
  if (node.note) return { text: node.note, perLine: 30, color: MUTED }
  const parts = [
    node.definition ? node.definition.text + '\n(' + node.definition.source + ')' : null,
    node.explain ? node.explain.join(' ') : null,
    node.example ? 'Example: ' + node.example : null,
  ].filter((p): p is string => p !== null)
  return parts.length ? { text: parts.join('\n\n'), perLine: 56, color: INK } : null
}

/** One box with what sits beside it: the box, its picture (gap 56) and its side text (gap 56), centred on one line. */
function unitOf(node: PlanNode, ids: (n: string) => string, cols?: { card: number; pic: number }): Unit {
  const c = cardSize(node)
  const cardId = ids(node.id)
  const pic = besideOf(node, cardId)
  const side = sideText(node)
  const noteLines = side ? wrap(side.text, side.perLine) : []
  const note = side ? { w: Math.ceil(Math.max(...noteLines.map((l) => l.length)) * FONT.note * 0.62), h: Math.ceil(noteLines.length * FONT.note * 1.25) } : null
  const h = Math.max(c.h, pic?.h ?? 0, note?.h ?? 0)
  const parts: El[] = []
  // in an explainer's table the boxes share a centre line, the pictures a column and the notes a column
  const card = { x: cols ? Math.round((cols.card - c.w) / 2) : 0, y: Math.round((h - c.h) / 2), w: c.w, h: c.h }
  parts.push({ id: cardId, type: node.shape, ...card, width: c.w, height: c.h, fillStyle: 'solid', ...ROLE_LOOK[node.role] })
  parts.push({ id: cardId + '-label', type: 'text', text: c.text, fontSize: 20, fontFamily: 'normal', containerId: cardId, strokeColor: node.role === 'future' ? '#8a8a85' : INK })
  let x = cols ? cols.card : c.w
  if (pic) {
    x += SPACE.beside
    const dy = Math.round((h - pic.h) / 2)
    for (const e of pic.els) parts.push({ ...e, x: Number(e.x) + x, y: Number(e.y) + dy })
    x += cols ? cols.pic : pic.w
  } else if (cols?.pic) x += SPACE.beside + cols.pic
  if (note) {
    x += SPACE.beside
    parts.push({ id: cardId + '-note', type: 'text', text: noteLines.join('\n'), fontSize: FONT.note, fontFamily: 'normal', strokeColor: side!.color, x, y: Math.round((h - note.h) / 2), width: note.w, height: note.h })
    x += note.w
  }
  return { id: cardId, node, w: x, h, card, parts }
}

// Made on first layout, so the engine is not set up while the app loads.
let elk: InstanceType<typeof ELK> | undefined

/** The distance from a segment to a box, 0 when they touch (the check's segmentToBox, for the engine's own choices). */
function segmentGap(a: [number, number], b: [number, number], r: Box) {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4))
  let d = Infinity
  for (let i = 0; i <= n; i++) {
    const x = a[0] + ((b[0] - a[0]) * i) / n, y = a[1] + ((b[1] - a[1]) * i) / n
    d = Math.min(d, Math.hypot(Math.max(0, r.x - x, x - r.x - r.w), Math.max(0, r.y - y, y - r.y - r.h)))
  }
  return d
}

/**
 * Where the k-th of n arrows lands along a box's top, as a fraction of its width. A rectangle spreads them evenly; a
 * diamond or an ellipse keeps them near its top point, where the outline is still close to the box's top edge.
 */
function inFraction(shape: PlanNode['shape'], k: number, n: number) {
  const f = (k + 1) / (n + 1)
  return shape === 'rectangle' ? f : 0.5 + (f - 0.5) * 0.5
}

/** How far down a shape's outline is at fraction fx of its width, as a fraction of its height (0 for a rectangle). */
export function outlineTop(shape: PlanNode['shape'], fx: number) {
  const d = Math.abs(fx - 0.5)
  if (shape === 'diamond') return Math.min(0.5, d)
  if (shape === 'ellipse') return 0.5 - Math.sqrt(Math.max(0, 0.25 - d * d))
  return 0
}

export interface Laid { els: El[]; box: Box }

/** One section's boxes and arrows, laid out by ELK (layered, top to bottom), at (0, 0). extra: more room per attempt. */
async function flowSection(units: Unit[], plan: DiagramPlan, ids: (n: string) => string, extra: number): Promise<Laid> {
  const mine = new Set(units.map((u) => u.node.id))
  const edges = plan.edges.map((e, i) => ({ ...e, i })).filter((e) => mine.has(e.from) && mine.has(e.to))
  const byNode = new Map(units.map((u) => [u.node.id, u]))
  // Ports on the box itself (not on the text or picture beside it). Every arrow out of a box leaves from one port, the
  // middle of its bottom edge, so a box's arrows share one trunk and split below it, the way a tree is drawn; it is
  // also the only bottom point a diamond or an ellipse has. Arrows into a box land on their own points along its top,
  // so their heads never pile up, in the order of where they come from (the second pass below), so they do not cross.
  // An arrow that goes back up (a cycle) leaves and enters on the left side instead, the side with no text beside it,
  // so it loops close around the left of the boxes rather than round the whole section.
  const outPort = (e: { i: number; from: string }) => (back.has(e.i) ? 'b' + e.i + 's' : 'o:' + e.from)
  const inPort = (e: { i: number }) => (back.has(e.i) ? 'b' + e.i + 't' : 'p' + e.i + 't')
  let back = new Set<number>()
  const portsOf = (order: Map<string, number[]>) => {
    const ports = new Map<string, ElkPort[]>()
    for (const u of units) {
      const list: ElkPort[] = []
      if (edges.some((e) => e.from === u.node.id && !back.has(e.i))) list.push({ id: 'o:' + u.node.id, x: u.card.x + u.card.w / 2, y: u.card.y + u.card.h, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'SOUTH' } })
      const ins = (order.get(u.node.id) ?? edges.filter((e) => e.to === u.node.id).map((e) => e.i)).filter((i) => !back.has(i))
      ins.forEach((i, k) => list.push({ id: 'p' + i + 't', x: u.card.x + u.card.w * inFraction(u.node.shape, k, ins.length), y: u.card.y, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'NORTH' } }))
      const loops = edges.filter((e) => back.has(e.i) && (e.from === u.node.id || e.to === u.node.id))
      loops.forEach((e, k) => list.push({ id: 'b' + e.i + (e.from === u.node.id ? 's' : 't'), x: u.card.x, y: u.card.y + (u.card.h * (k + 1)) / (loops.length + 1), width: 0, height: 0, layoutOptions: { 'elk.port.side': 'WEST' } }))
      ports.set(u.node.id, list)
    }
    return ports
  }
  let ports = portsOf(new Map())
  const leaf = (u: Unit): ElkNode => ({ id: u.node.id, width: u.w, height: u.h, ports: ports.get(u.node.id), layoutOptions: { 'elk.portConstraints': 'FIXED_POS' } })
  // ELK reads spacing from each node's own options, so a group needs them too: they are not inherited
  const spacing = {
    'elk.spacing.nodeNode': String(SPACE.beside + extra), 'elk.layered.spacing.nodeNodeBetweenLayers': String(SPACE.between + extra),
    'elk.spacing.edgeNode': String(SPACE.gap + 8 + extra), 'elk.layered.spacing.edgeNodeBetweenLayers': String(SPACE.gap + 8 + extra),
    // between layers too: ELK's default is 10, so arrows that turn in one channel ran on top of each other
    'elk.spacing.edgeEdge': String(SPACE.edges + extra), 'elk.layered.spacing.edgeEdgeBetweenLayers': String(SPACE.edges + extra), 'elk.spacing.edgeLabel': '16',
  }
  const groups = plan.groups.filter((g) => g.nodes.every((n) => mine.has(n)))
  const grouped = new Set(groups.flatMap((g) => g.nodes))
  const label = (t: string) => ({ text: t, width: Math.ceil(t.length * FONT.edgeLabel * 0.62), height: Math.ceil(FONT.edgeLabel * 1.25) })
  const graphOf = (): ElkNode => ({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'DOWN', 'elk.hierarchyHandling': 'INCLUDE_CHILDREN', 'elk.edgeRouting': 'ORTHOGONAL',
      'elk.json.edgeCoords': 'ROOT', 'elk.json.shapeCoords': 'ROOT', 'elk.padding': '[top=0,left=0,bottom=0,right=0]',
      ...spacing, 'elk.spacing.componentComponent': String(SPACE.between + extra),
      // the plan's order is kept where it costs no crossing: fewer crossings win over the order the planner wrote
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES', 'elk.layered.considerModelOrder.crossingCounterNodeInfluence': '0.001',
      'elk.layered.considerModelOrder.crossingCounterPortInfluence': '0.001', 'elk.separateConnectedComponents': 'false',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF', 'elk.edgeLabels.placement': 'CENTER',
    },
    children: [
      ...groups.map((g) => ({
        id: 'g:' + g.id,
        children: g.nodes.map((n) => leaf(byNode.get(n)!)),
        layoutOptions: { ...spacing, 'elk.padding': '[top=' + (SPACE.inset + 25 + SPACE.gap + 16 + extra) + ',left=' + (56 + extra) + ',bottom=' + (56 + extra) + ',right=' + (56 + extra) + ']' },
      })),
      ...units.filter((u) => !grouped.has(u.node.id)).map(leaf),
    ],
    edges: edges.map((e): ElkExtendedEdge => ({ id: 'e' + e.i, sources: [outPort(e)], targets: [inPort(e)], ...(e.label ? { labels: [label(e.label)] } : {}) })),
  })
  const engine = (elk ??= new ELK())
  let out = await engine.layout(graphOf())
  // second pass: each box's incoming arrows land left to right in the order their sources sit, so they never cross
  // on the way in. One more ELK run on a section of at most 16 boxes.
  const startX = new Map((out.edges ?? []).map((e) => [e.id, e.sections?.[0]?.startPoint.x ?? 0]))
  const order = new Map(units.map((u) => [u.node.id, edges.filter((e) => e.to === u.node.id).sort((p, q) => startX.get('e' + p.i)! - startX.get('e' + q.i)!).map((e) => e.i)]))
  const top = new Map<string, number>()
  const tops = (n: ElkNode): void => { top.set(n.id, n.y ?? 0); (n.children ?? []).forEach(tops) }
  ;(out.children ?? []).forEach(tops)
  back = new Set(edges.filter((e) => top.get(e.to)! < top.get(e.from)!).map((e) => e.i))
  if (back.size || [...order.entries()].some(([n, list]) => list.join() !== edges.filter((e) => e.to === n).map((e) => e.i).join())) {
    ports = portsOf(order)
    out = await engine.layout(graphOf())
  }
  const els: El[] = []
  const frames: { title: El; x: number; y: number; w: number; h: number }[] = []
  const cardAt = new Map<string, Box>()
  const place = (n: ElkNode) => {
    if (n.id.startsWith('g:')) {
      const g = groups.find((x) => 'g:' + x.id === n.id)!
      els.push({ id: ids('group-' + g.id), type: 'rectangle', x: n.x, y: n.y, width: n.width, height: n.height, backgroundColor: 'transparent', strokeColor: '#9b9b96', strokeWidth: 1, fillStyle: 'solid' })
      els.push({ id: ids('group-' + g.id) + '-title', type: 'text', text: g.label, fontSize: FONT.group, fontFamily: 'normal', strokeColor: MUTED, x: (n.x ?? 0) + SPACE.inset + 4, y: (n.y ?? 0) + SPACE.inset, width: Math.ceil(g.label.length * FONT.group * 0.62), height: Math.ceil(FONT.group * 1.25) })
      frames.push({ title: els[els.length - 1], x: n.x ?? 0, y: n.y ?? 0, w: n.width ?? 0, h: n.height ?? 0 })
      for (const c of n.children ?? []) place(c)
      return
    }
    const u = byNode.get(n.id)!
    cardAt.set(n.id, { x: u.card.x + (n.x ?? 0), y: u.card.y + (n.y ?? 0), w: u.card.w, h: u.card.h })
    for (const p of u.parts) els.push({ ...p, x: Number(p.x ?? 0) + (n.x ?? 0), y: Number(p.y ?? 0) + (n.y ?? 0) })
  }
  for (const c of out.children ?? []) place(c)
  for (const e of out.edges ?? []) {
    const plain = edges.find((x) => 'e' + x.i === e.id)!
    const s = e.sections?.[0]
    if (!s) continue
    const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => [p.x, p.y] as [number, number])
    // the port sits on the box's top edge; on a diamond or an ellipse the outline is lower there, so the last leg goes
    // straight on down to it, and the arrow binds to that outline point: its head touches the shape, square on
    const t = cardAt.get(plain.to)!, src = cardAt.get(plain.from)!
    const side = (b: Box, p: [number, number]): [number, number] => [(p[0] - b.x) / b.w, (p[1] - b.y) / b.h]
    if (back.has(plain.i)) {
      // a loop binds on the left, at the middle of the side, where every shape's outline meets its box
      pts[0] = [src.x, src.y + src.h / 2]; pts[pts.length - 1] = [t.x, t.y + t.h / 2]
      els.push(arrow(ids('edge-' + plain.i), pts, ids(plain.from), side(src, pts[0]), ids(plain.to), side(t, pts[pts.length - 1]), plain.dashed, plan))
    } else {
      const fx = (pts[pts.length - 1][0] - t.x) / t.w
      const fy = outlineTop(byNode.get(plain.to)!.node.shape, fx)
      pts[pts.length - 1] = [pts[pts.length - 1][0], t.y + fy * t.h]
      els.push(arrow(ids('edge-' + plain.i), pts, ids(plain.from), [(pts[0][0] - src.x) / src.w, 1], ids(plain.to), [fx, fy], plain.dashed, plan))
    }
    const l = e.labels?.[0]
    if (l && plain.label) els.push({ id: ids('edge-' + plain.i) + '-label', type: 'text', text: plain.label, fontSize: FONT.edgeLabel, fontFamily: 'normal', strokeColor: MUTED, x: l.x, y: l.y, width: l.width, height: l.height })
  }
  // A group's title goes in the first corner of its tile that no arrow passes near: arrows enter a group through its
  // top, and a title in their way sat on them (ELK routes round boxes, not round a title it does not know of).
  const routes = els.filter((e) => e.type === 'arrow').map((a) => (a.points as [number, number][]).map(([x, y]) => [Number(a.x) + x, Number(a.y) + y] as [number, number]))
  const clear = (b: Box) => routes.every((pts) => pts.slice(1).every((q, i) => segmentGap(pts[i], q, b) >= SPACE.gap))
  for (const f of frames) {
    const w = Number(f.title.width), h = Number(f.title.height), m = SPACE.inset
    const corners = [[f.x + m + 4, f.y + m], [f.x + f.w - m - w, f.y + m], [f.x + m + 4, f.y + f.h - m - h], [f.x + f.w - m - w, f.y + f.h - m - h]]
    const at = corners.find(([x, y]) => clear({ x, y, w, h }))
    if (at) Object.assign(f.title, { x: at[0], y: at[1] })
  }
  return { els, box: { x: 0, y: 0, w: out.width ?? 0, h: out.height ?? 0 } }
}

/**
 * An explainer section (boxes with notes or pictures), or boxes with no arrows: a table in the plan's order, top to
 * bottom, with the boxes on one centre line, then a column of pictures and a column of notes (friday-diagramming:
 * "the main chain runs top to bottom", the text and picture to the right of their box). Arrows join neighbours only,
 * straight down the centre line; an edge between boxes that are not neighbours would cross the boxes between, so it
 * is left out and reported.
 */
function stackSection(nodes: PlanNode[], plan: DiagramPlan, ids: (n: string) => string, extra: number, skipped: string[]): Laid {
  const sized = nodes.map((n) => ({ n, c: cardSize(n), pic: besideOf(n, 'x')?.w ?? 0 }))
  const cols = { card: Math.max(...sized.map((s) => s.c.w)), pic: Math.max(0, ...sized.map((s) => s.pic)) }
  const units = nodes.map((n) => unitOf(n, ids, cols))
  const els: El[] = []
  const at = new Map<string, Unit & { top: number }>()
  let y = 0, w = 0
  for (const u of units) {
    for (const p of u.parts) els.push({ ...p, x: Number(p.x ?? 0), y: Number(p.y ?? 0) + y })
    at.set(u.node.id, { ...u, top: y })
    y += u.h + SPACE.between + extra
    w = Math.max(w, u.w)
  }
  const order = nodes.map((n) => n.id)
  plan.edges.forEach((e, i) => {
    const a = order.indexOf(e.from), b = order.indexOf(e.to)
    if (a < 0 || b < 0) return
    if (Math.abs(a - b) !== 1) { skipped.push(e.from + ' → ' + e.to); return }
    const s = at.get(e.from)!, t = at.get(e.to)!
    const down = b > a
    const sy = s.top + s.card.y + (down ? s.card.h : 0), ty = t.top + t.card.y + (down ? 0 : t.card.h)
    const cx = cols.card / 2
    els.push(arrow(ids('edge-' + i), [[cx, sy], [cx, ty]], ids(e.from), [0.5, down ? 1 : 0], ids(e.to), [0.5, down ? 0 : 1], e.dashed, plan))
    if (e.label) els.push({ id: ids('edge-' + i) + '-label', type: 'text', text: e.label, fontSize: FONT.edgeLabel, fontFamily: 'normal', strokeColor: MUTED, x: cx + 16, y: (sy + ty) / 2 - 12, width: Math.ceil(e.label.length * FONT.edgeLabel * 0.62), height: Math.ceil(FONT.edgeLabel * 1.25) })
  })
  return { els, box: { x: 0, y: 0, w, h: Math.max(0, y - SPACE.between - extra) } }
}

/**
 * A network (no main direction, e.g. a fully connected graph): the boxes on a circle, every arrow a straight chord. On a
 * circle no chord passes through a box it does not join; the radius grows until the check agrees.
 */
function ringSection(units: Unit[], plan: DiagramPlan, ids: (n: string) => string, extra: number): Laid {
  const n = units.length
  const big = Math.max(...units.map((u) => Math.hypot(u.w, u.h)))
  const r = n === 1 ? 0 : (big + SPACE.between + extra * 2) / (2 * Math.sin(Math.PI / n)) + extra
  // start so a square sits level (corners at 45°), a triangle points up, and so on
  const start = -Math.PI / 2 + (n % 2 === 0 ? Math.PI / n : 0)
  const at = new Map(units.map((u, i) => {
    const a = start + (i * 2 * Math.PI) / n
    return [u.node.id, { x: Math.round(r * Math.cos(a) - u.w / 2), y: Math.round(r * Math.sin(a) - u.h / 2) }]
  }))
  const els: El[] = []
  for (const u of units) for (const p of u.parts) els.push({ ...p, x: Number(p.x ?? 0) + at.get(u.node.id)!.x, y: Number(p.y ?? 0) + at.get(u.node.id)!.y })
  const mine = new Set(units.map((u) => u.node.id))
  const byNode = new Map(units.map((u) => [u.node.id, u]))
  plan.edges.forEach((e, i) => {
    if (!mine.has(e.from) || !mine.has(e.to)) return
    const centre = (id: string) => { const u = byNode.get(id)!, p = at.get(id)!; return [p.x + u.card.x + u.card.w / 2, p.y + u.card.y + u.card.h / 2] as [number, number] }
    els.push(arrow(ids('edge-' + i), [centre(e.from), centre(e.to)], ids(e.from), [0.5, 0.5], ids(e.to), [0.5, 0.5], e.dashed, plan))
    if (e.label) {
      const [a, b] = [centre(e.from), centre(e.to)]
      els.push({ id: ids('edge-' + i) + '-label', type: 'text', text: e.label, fontSize: FONT.edgeLabel, fontFamily: 'normal', strokeColor: MUTED, x: (a[0] + b[0]) / 2 + 16, y: (a[1] + b[1]) / 2 - 30, width: Math.ceil(e.label.length * FONT.edgeLabel * 0.62), height: Math.ceil(FONT.edgeLabel * 1.25) })
    }
  })
  return shift(els)
}

export function arrow(id: string, pts: [number, number][], from: string, fromFp: [number, number], to: string, toFp: [number, number], dashed: boolean | undefined, plan: DiagramPlan): El {
  const [x0, y0] = pts[0]
  return {
    // an elbow route is drawn with sharp corners: a curve through its bends swings past them, across other arrows and labels
    id, type: 'arrow', x: x0, y: y0, points: pts.map(([x, y]) => [x - x0, y - y0]), strokeColor: INK, strokeWidth: 2, rounded: false,
    ...(dashed ? { strokeStyle: 'dashed', strokeColor: '#9b9b96' } : {}),
    startArrowhead: null, endArrowhead: plan.directed === false ? null : 'arrow',
    startBinding: { elementId: from, fixedPoint: fromFp, mode: 'orbit' }, endBinding: { elementId: to, fixedPoint: toFp, mode: 'orbit' },
  }
}

function bounds(els: El[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const e of els) {
    // a box's label has no place of its own: the page centres it in its box
    if (e.containerId) continue
    const pts = Array.isArray(e.points) ? (e.points as [number, number][]).map(([px, py]) => [Number(e.x) + px, Number(e.y) + py]) : [[Number(e.x), Number(e.y)], [Number(e.x) + Number(e.width ?? 0), Number(e.y) + Number(e.height ?? 0)]]
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) }
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 }
}

/** Elements moved so their bounds start at (0, 0). */
export function shift(els: El[], dx?: number, dy?: number): Laid {
  const b = bounds(els)
  const mx = dx ?? -b.x, my = dy ?? -b.y
  const moved = els.map((e) => ({ ...e, x: Number(e.x ?? 0) + mx, y: Number(e.y ?? 0) + my }))
  return { els: moved, box: { x: 0, y: 0, w: b.w, h: b.h } }
}

export interface LayoutResult {
  /** Board elements in draw order, ready for board_apply_patch's put (ids are prefixed, so they never clash). */
  elements: El[]
  /** plan node id → the box's element id. */
  boxes: Record<string, string>
  width: number
  height: number
  /** How many layouts it took to pass the check, and what is left if none did (empty when it passed). */
  attempts: number
  problems: { rule: string; ids: string[]; what: string }[]
  /** Edges an explainer table leaves out: they join boxes that are not neighbours, so they would cross the boxes between. */
  skippedEdges: string[]
}

/**
 * The plan as board elements, at origin (its top-left). prefix keeps the ids apart from what is on the board already.
 * Each attempt that fails the layout check is laid out again with more room, up to 6 times.
 */
export async function layoutPlan(plan: DiagramPlan, opts: { origin?: [number, number]; prefix: string }): Promise<LayoutResult> {
  const ids = (n: string) => opts.prefix + n
  let last: { els: El[]; problems: LayoutResult['problems'] } | null = null
  let skipped: string[] = []
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const extra = attempt * 24
    const laid: Laid[] = []
    skipped = []
    for (const s of plan.sections) {
      const units = s.nodes.map((n) => unitOf(n, ids))
      const mine = new Set(s.nodes.map((n) => n.id))
      const linked = plan.edges.some((e) => mine.has(e.from) && mine.has(e.to))
      const grouped = plan.groups.some((g) => g.nodes.some((n) => mine.has(n)))
      const explainer = s.nodes.some((n) => sideText(n) || n.picture || n.graph || n.matrix)
      // the table keeps only arrows between neighbours, so it is for a straight chain; a tree or a fork is a flow
      const order = s.nodes.map((n) => n.id)
      const chain = plan.edges.every((e) => !mine.has(e.from) || !mine.has(e.to) || Math.abs(order.indexOf(e.from) - order.indexOf(e.to)) === 1)
      const format = s.format === 'map' ? null : FORMAT_LAYOUT[s.format]
      const body = format ? format(s, ids, extra)
        : plan.layout === 'network' && units.length > 1 ? ringSection(units, plan, ids, extra)
        : (linked || grouped) && !(explainer && !grouped && chain) ? await flowSection(units, plan, ids, extra)
        : stackSection(s.nodes, plan, ids, extra, skipped)
      let b = shift(body.els)
      // a lead paragraph sits above the section's body, in every format
      if (s.lead) {
        const lines = wrap(s.lead, 72)
        const leadH = Math.ceil(lines.length * FONT.note * 1.25)
        b = shift([{ id: ids('section-' + s.id) + '-lead', type: 'text', text: lines.join('\n'), fontSize: FONT.note, fontFamily: 'normal', strokeColor: INK, x: 0, y: 0, width: Math.ceil(Math.max(...lines.map((l) => l.length)) * FONT.note * 0.62), height: leadH }, ...shift(b.els, 0, leadH + SPACE.gap + 16).els])
      }
      // a section with a title gets a tile, its title inside at the top left; an untitled one-section graph needs none.
      // The other formats always get a tile: their free text is spaced as lines of one tile, not as loose shapes.
      if (!s.title && s.format === 'map') { laid.push(b); continue }
      const pad = SPACE.sectionPad + extra / 2
      const titleH = 30
      const top = s.title ? SPACE.inset + titleH + SPACE.gap + 16 : pad
      const inner = shift(b.els, pad, top)
      const titleW = s.title ? Math.ceil(s.title.length * 24 * 0.62) : 0
      const w = Math.max(b.box.w + pad * 2, titleW + SPACE.inset * 2 + 8), h = top + b.box.h + pad
      laid.push({
        els: [
          { id: ids('section-' + s.id), type: 'rectangle', x: 0, y: 0, width: w, height: h, backgroundColor: TILE, strokeColor: 'transparent', fillStyle: 'solid', roughness: 0 },
          ...(s.title ? [{ id: ids('section-' + s.id) + '-title', type: 'text', text: s.title, fontSize: 24, fontFamily: 'normal', strokeColor: INK, x: SPACE.inset + 4, y: SPACE.inset, width: titleW, height: titleH }] : []),
          ...inner.els,
        ],
        box: { x: 0, y: 0, w, h },
      })
    }
    // sections side by side, at most 3 to a row, tops aligned
    const els: El[] = []
    let y = 0
    if (plan.title) {
      els.push({ id: ids('plan-title'), type: 'text', text: plan.title, fontSize: 28, fontFamily: 'normal', strokeColor: INK, x: 0, y: 0, width: Math.ceil(plan.title.length * 28 * 0.62), height: 35 })
      y = 35 + SPACE.gap + 24
    }
    // where the numbers come from (an operation on the person's data), one muted line under the title
    if (plan.data) {
      const lines = wrap(plan.data, 96)
      const h = Math.ceil(lines.length * FONT.note * 1.25)
      els.push({ id: ids('plan-data'), type: 'text', text: lines.join('\n'), fontSize: FONT.note, fontFamily: 'normal', strokeColor: MUTED, x: 0, y, width: Math.ceil(Math.max(...lines.map((l) => l.length)) * FONT.note * 0.62), height: h })
      y += h + SPACE.gap + 24
    }
    for (let i = 0; i < laid.length; i += SPACE.maxRow) {
      const row = laid.slice(i, i + SPACE.maxRow)
      let x = 0
      for (const l of row) {
        els.push(...shift(l.els, x, y).els)
        x += l.box.w + SPACE.sections
      }
      y += Math.max(...row.map((l) => l.box.h)) + SPACE.sections
    }
    const [ox, oy] = opts.origin ?? [0, 0]
    const placed = els.map((e) => ({ ...e, x: Math.round(Number(e.x) + ox), y: Math.round(Number(e.y) + oy) }))
    const problems = checkPlaced(placed)
    last = { els: placed, problems }
    if (!problems.length) return result(plan, ids, placed, attempt + 1, [], skipped)
  }
  return result(plan, ids, last!.els, ATTEMPTS, last!.problems, skipped)
}

function result(plan: DiagramPlan, ids: (n: string) => string, els: El[], attempts: number, problems: LayoutResult['problems'], skipped: string[]): LayoutResult {
  const b = bounds(els)
  const boxes = Object.fromEntries(plan.sections.flatMap((s) => s.nodes.map((n) => [n.id, ids(n.id)])))
  return { elements: els, boxes, width: Math.round(b.w), height: Math.round(b.h), attempts, problems, skippedEdges: skipped }
}

/**
 * The layout check on the elements as board_apply_patch will store them: normalised the same way, with bound arrow
 * ends moved to the box outlines. Exported for the tests. Crossings and detours are left to ELK's routing and held to
 * a bar by the tests (arrowStats): more room, the only thing a retry changes, does not take a crossing away.
 */
export function checkPlaced(els: El[]): LayoutResult['problems'] {
  const live = new Map(els.map((e) => [String(e.id), String(e.type)]))
  const board = new Map(els.map((e) => [String(e.id), normalizeElement(e, null, live)]))
  for (const a of placeArrows(board, new Set(board.keys()))) board.set(String(a.id), a)
  return lintLayout([...board.values()], new Set(board.keys())).problems.filter((p) => p.rule !== 'cross' && p.rule !== 'detour').map((p) => ({ rule: p.rule, ids: p.ids, what: p.what }))
}
