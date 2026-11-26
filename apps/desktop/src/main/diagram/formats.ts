// The section formats other than map (plan.ts SECTION_FORMATS; handoffs/explainer-formats.md). map, boxes joined by
// arrows, stays friday's signature and is laid out by layout.ts. These six are for content whose shape is not a graph:
// steps (an ordered procedure or a worked example), compare (options against the same aspects), timeline (events in
// time order), cycle (stages that repeat), card (one term with its definition, explanation and example) and bullets (a
// list with no order). Each draws its own order from the order of the nodes, so none takes edges.
//
// Every section of these formats sits in a tile (layout.ts), so its free text is spaced as lines of one tile: 6 units
// apart is enough for the check, and the layouts give more for reading. Shapes keep the 40-unit gap, and text keeps 40
// from a shape that does not hold it.
import type { DiagramPlan, PlanNode, SectionFormat } from './plan'
import { arrow, besideOf, cardSize, FONT, INK, MUTED, ROLE_LOOK, shift, sideText, SPACE, wrap, type El, type Laid } from './layout'

type Section = DiagramPlan['sections'][number]
type Layout = (s: Section, ids: (n: string) => string, extra: number) => Laid

/** The arrows a format draws always have a direction, whatever the plan says for its map sections. */
const DIRECTED = { directed: true } as DiagramPlan
const RULE = '#9b9b96'
/** Room between lines of text that belong together (a title and its body), and between list items. */
const LINE_GAP = 12
const ITEM_GAP = 24

function text(id: string, lines: string[], x: number, y: number, fontSize: number, color: string): El {
  return {
    id, type: 'text', text: lines.join('\n'), fontSize, fontFamily: 'normal', strokeColor: color, x, y,
    width: Math.ceil(Math.max(...lines.map((l) => l.length)) * fontSize * 0.62), height: Math.ceil(lines.length * fontSize * 1.25),
  }
}
const w = (e: El) => Number(e.width)
const h = (e: El) => Number(e.height)
/** A node's side text as one paragraph: definition (source), explanation, example. */
const flat = (n: PlanNode) => sideText(n)?.text.replace(/\n\n/g, ' ').replace(/\n/g, ' ') ?? ''
const titleOf = (n: PlanNode) => n.label + (n.subtitle ? ' · ' + n.subtitle : '')

/** Numbered circles down the left, joined by arrows; each step's name and side text to the right; its picture after. */
const steps: Layout = (s, ids, extra) => {
  const D = 80
  const textX = D + SPACE.beside
  const rows = s.nodes.map((n) => {
    const id = ids(n.id)
    const title = text(id + '-title', wrap(titleOf(n), 48), textX, 0, 24, INK)
    const side = sideText(n)
    const body = side ? text(id + '-note', wrap(side.text, 60), textX, h(title) + LINE_GAP, FONT.note, side.color) : null
    return { n, id, title, body, pic: besideOf(n, id), textW: Math.max(w(title), body ? w(body) : 0), textH: h(title) + (body ? LINE_GAP + h(body) : 0) }
  })
  const picX = textX + Math.max(...rows.map((r) => r.textW)) + SPACE.beside
  const els: El[] = []
  let y = 0
  const tops: number[] = []
  rows.forEach((r, i) => {
    const rowH = Math.max(D, r.textH, r.pic?.h ?? 0)
    tops.push(y)
    els.push({ id: r.id, type: 'ellipse', x: 0, y, width: D, height: D, fillStyle: 'solid', ...ROLE_LOOK[r.n.role] })
    els.push({ id: r.id + '-label', type: 'text', text: String(i + 1), fontSize: 24, fontFamily: 'normal', containerId: r.id, strokeColor: INK })
    els.push({ ...r.title, y })
    if (r.body) els.push({ ...r.body, y: y + Number(r.body.y) })
    if (r.pic) for (const e of r.pic.els) els.push({ ...e, x: Number(e.x) + picX, y: Number(e.y) + y })
    y += rowH + SPACE.between + extra
  })
  for (let i = 0; i + 1 < rows.length; i++) {
    els.push(arrow(ids(s.id + '-step-' + i), [[D / 2, tops[i] + D], [D / 2, tops[i + 1]]], rows[i].id, [0.5, 1], rows[i + 1].id, [0.5, 0], false, DIRECTED))
  }
  return shift(els)
}

/** A table: the options' boxes across the top, the aspects down the left, a cell of text where they meet, rules between rows. */
const compare: Layout = (s, ids, extra) => {
  const aspects = s.aspects ?? []
  const colGap = SPACE.beside + extra
  const heads = s.nodes.map((n) => ({ n, c: cardSize(n) }))
  const names = aspects.map((a, r) => text(ids(s.id + '-aspect-' + r), wrap(a, 18), 0, 0, FONT.note, MUTED))
  const cells = s.nodes.map((n) => (n.cells ?? []).map((t, r) => text(ids(n.id) + '-cell-' + r, wrap(t, 28), 0, 0, FONT.note, INK)))
  const colW = heads.map((hd, c) => Math.max(hd.c.w, ...cells[c].map(w)))
  const xs: number[] = []
  let x = Math.max(...names.map(w)) + colGap
  for (const cw of colW) { xs.push(x); x += cw + colGap }
  const right = x - colGap
  const headH = Math.max(...heads.map((hd) => hd.c.h))
  const els: El[] = []
  heads.forEach((hd, c) => {
    const id = ids(hd.n.id)
    els.push({ id, type: 'rectangle', x: xs[c], y: headH - hd.c.h, width: hd.c.w, height: hd.c.h, fillStyle: 'solid', ...ROLE_LOOK[hd.n.role] })
    els.push({ id: id + '-label', type: 'text', text: hd.c.text, fontSize: 20, fontFamily: 'normal', containerId: id, strokeColor: hd.n.role === 'future' ? '#8a8a85' : INK })
  })
  let y = headH + SPACE.gap + 16 + extra
  aspects.forEach((_, r) => {
    const rowH = Math.max(h(names[r]), ...cells.map((col) => h(col[r])))
    els.push({ ...names[r], x: 0, y })
    cells.forEach((col, c) => els.push({ ...col[r], x: xs[c], y }))
    y += rowH
    if (r + 1 < aspects.length) {
      y += SPACE.gap / 2 + extra / 2
      els.push({ id: ids(s.id + '-rule-' + r), type: 'line', x: 0, y, points: [[0, 0], [right, 0]], strokeColor: RULE, strokeWidth: 1 })
      y += SPACE.gap / 2 + extra / 2
    }
  })
  return shift(els)
}

/** Dots on one line, left to right, joined by arrows: the time above each dot, the event's name and text below. */
const timeline: Layout = (s, ids, extra) => {
  const D = 40
  const cols = s.nodes.map((n) => {
    const id = ids(n.id)
    const when = text(id + '-when', wrap(n.when ?? '', 20), 0, 0, 22, INK)
    const title = text(id + '-title', wrap(titleOf(n), 24), 0, 0, 22, INK)
    const side = sideText(n)
    const body = side ? text(id + '-note', wrap(flat(n), 28), 0, 0, FONT.note, side.color) : null
    return { n, id, when, title, body, w: Math.max(200, w(when), w(title), body ? w(body) : 0) }
  })
  const whenH = Math.max(...cols.map((c) => h(c.when)))
  const dotY = whenH + SPACE.gap
  const belowY = dotY + D + SPACE.gap
  const els: El[] = []
  const xs: number[] = []
  let x = 0
  for (const c of cols) {
    xs.push(x)
    els.push({ ...c.when, x, y: whenH - h(c.when) })
    els.push({ id: c.id, type: 'ellipse', x, y: dotY, width: D, height: D, fillStyle: 'solid', ...ROLE_LOOK[c.n.role] })
    els.push({ ...c.title, x, y: belowY })
    if (c.body) els.push({ ...c.body, x, y: belowY + h(c.title) + LINE_GAP })
    x += c.w + SPACE.beside + extra
  }
  for (let i = 0; i + 1 < cols.length; i++) {
    els.push(arrow(ids(s.id + '-next-' + i), [[xs[i] + D, dotY + D / 2], [xs[i + 1], dotY + D / 2]], cols[i].id, [1, 0.5], cols[i + 1].id, [0, 0.5], false, DIRECTED))
  }
  return shift(els)
}

/** The stages' boxes on a circle, clockwise from the top, each joined to the next and the last back to the first; each stage's text in a list below. */
const cycle: Layout = (s, ids, extra) => {
  const n = s.nodes.length
  const cards = s.nodes.map((node) => ({ node, id: ids(node.id), c: cardSize(node) }))
  const big = Math.max(...cards.map((k) => Math.hypot(k.c.w, k.c.h)))
  const r = (big + SPACE.between + extra * 2) / (2 * Math.sin(Math.PI / n)) + extra
  const els: El[] = []
  const centre = cards.map((k, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
    const cx = r * Math.cos(a), cy = r * Math.sin(a)
    els.push({ id: k.id, type: k.node.shape, x: Math.round(cx - k.c.w / 2), y: Math.round(cy - k.c.h / 2), width: k.c.w, height: k.c.h, fillStyle: 'solid', ...ROLE_LOOK[k.node.role] })
    els.push({ id: k.id + '-label', type: 'text', text: k.c.text, fontSize: 20, fontFamily: 'normal', containerId: k.id, strokeColor: k.node.role === 'future' ? '#8a8a85' : INK })
    return [Math.round(cx), Math.round(cy)] as [number, number]
  })
  cards.forEach((k, i) => {
    const next = (i + 1) % n
    els.push(arrow(ids(s.id + '-next-' + i), [centre[i], centre[next]], k.id, [0.5, 0.5], cards[next].id, [0.5, 0.5], false, DIRECTED))
  })
  const ring = shift(els)
  let y = ring.box.h + SPACE.beside + extra
  const list: El[] = []
  for (const k of cards) {
    const body = flat(k.node)
    if (!body) continue
    const item = text(k.id + '-note', wrap(k.node.label + ': ' + body, 64), 0, y, FONT.note, sideText(k.node)!.color)
    list.push(item)
    y += h(item) + ITEM_GAP
  }
  return shift([...ring.els, ...list])
}

/** One card per term: the name, then the definition and its source, the explanation and the example, inside one frame; its picture beside. */
const card: Layout = (s, ids, extra) => {
  const PAD = 32
  const PER_ROW = 2
  const units = s.nodes.map((n) => {
    const id = ids(n.id)
    const parts: El[] = [text(id + '-term', wrap(n.label, 32), 0, 0, 28, INK)]
    if (n.subtitle) parts.push(text(id + '-sub', wrap(n.subtitle, 48), 0, 0, FONT.note, MUTED))
    if (n.definition) {
      parts.push(text(id + '-def', wrap(n.definition.text, 52), 0, 0, FONT.note, INK))
      parts.push(text(id + '-src', wrap('(' + n.definition.source + ')', 56), 0, 0, 18, MUTED))
    }
    if (n.explain) parts.push(text(id + '-explain', wrap(n.explain.join(' '), 52), 0, 0, FONT.note, INK))
    if (n.example) parts.push(text(id + '-example', wrap('Example: ' + n.example, 52), 0, 0, FONT.note, INK))
    if (n.note) parts.push(text(id + '-note', wrap(n.note, 52), 0, 0, FONT.note, MUTED))
    let y = PAD
    const placed = parts.map((p, i) => { const q = { ...p, x: PAD, y: y + (i > 0 ? LINE_GAP : 0) }; y = Number(q.y) + h(p); return q })
    const cw = Math.max(...parts.map(w)) + PAD * 2, ch = y + PAD
    const els: El[] = [{ id, type: 'rectangle', x: 0, y: 0, width: cw, height: ch, fillStyle: 'solid', ...ROLE_LOOK[n.role] }, ...placed]
    const pic = besideOf(n, id)
    if (pic) for (const e of pic.els) els.push({ ...e, x: Number(e.x) + cw + SPACE.beside, y: Number(e.y) })
    return shift(els)
  })
  const els: El[] = []
  let y = 0
  for (let i = 0; i < units.length; i += PER_ROW) {
    const row = units.slice(i, i + PER_ROW)
    let x = 0
    for (const u of row) { els.push(...shift(u.els, x, y).els); x += u.box.w + SPACE.between + extra }
    y += Math.max(...row.map((u) => u.box.h)) + SPACE.between + extra
  }
  return shift(els)
}

/** A list: one bullet per node, its name, then its text, with the wrapped lines hanging under the first. */
const bullets: Layout = (s, ids, extra) => {
  const els: El[] = []
  let y = 0
  for (const n of s.nodes) {
    const body = flat(n)
    const lines = wrap(titleOf(n) + (body ? ': ' + body : ''), 70).map((l, i) => (i === 0 ? '• ' : '   ') + l)
    const item = text(ids(n.id), lines, 0, y, FONT.note, INK)
    els.push(item)
    y += h(item) + ITEM_GAP + extra / 2
  }
  return shift(els)
}

export const FORMAT_LAYOUT: Record<Exclude<SectionFormat, 'map'>, Layout> = { steps, compare, timeline, cycle, card, bullets }
