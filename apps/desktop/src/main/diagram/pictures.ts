// The small concept pictures (friday-diagramming, "Show it, don't only say it"): a concept drawn with board shapes, its
// real structure and small real values. A picture is one thing on the board: its parts share the group
// "picture:<frame id>", so a person moves it as one, and the layout check treats it as its frame only (its parts sit
// close on purpose). Numbers that follow from others are computed here: the dot product's sum, the softmax shares.
import type { Picture } from './plan'

type El = Record<string, unknown>
export interface Drawn { w: number; h: number; els: El[] }

export const PICTURE_GROUP = 'picture:'
const PAD = 14
const INK = '#1e1e1e'
const MUTED = '#6b6b6b'
const LINE = '#9b9b96'
const FILLS = ['#a5d8ff', '#b2f2bb', '#ffec99', '#ffc9c9']
const SHADES = ['#ffffff', '#a5d8ff', '#4dabf7', '#1971c2']

const tw = (s: string, fs: number) => Math.ceil(s.length * fs * 0.62)
const fmt = (v: number) => {
  const r = Math.round(v * 100) / 100
  return (r < 0 ? '−' : '') + String(Math.abs(r))
}

/** Softmax as whole percentages that add up to exactly 100 (largest remainder). */
export function softmaxPercents(scores: number[]): number[] {
  const m = Math.max(...scores)
  const e = scores.map((s) => Math.exp(s - m))
  const sum = e.reduce((a, b) => a + b, 0)
  const raw = e.map((v) => (v / sum) * 100)
  const out = raw.map(Math.floor)
  const order = raw.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  const short = 100 - out.reduce((a, b) => a + b, 0)
  for (let k = 0; k < short; k++) out[order[k % order.length][1]]++
  return out
}

export const dotProduct = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0)

/** A picture's elements, its frame first, at (0, 0) to (w, h). */
export function drawPicture(pic: Picture, frameId: string): Drawn {
  const group = [PICTURE_GROUP + frameId]
  const els: El[] = []
  let n = 0
  const nid = () => frameId + '-' + n++
  const rect = (x: number, y: number, w: number, h: number, fill: string, extra: El = {}) => {
    const id = nid()
    els.push({ id, type: 'rectangle', x, y, width: w, height: h, backgroundColor: fill, fillStyle: 'solid', strokeColor: INK, strokeWidth: 1, roughness: 0, ...extra })
    return id
  }
  const text = (x: number, y: number, s: string, fs = 14, color = INK, extra: El = {}) => {
    els.push({ id: nid(), type: 'text', x, y, width: tw(s, fs), height: Math.ceil(fs * 1.25), text: s, fontSize: fs, fontFamily: 'normal', strokeColor: color, ...extra })
  }
  const label = (container: string, s: string, fs = 13) => els.push({ id: nid(), type: 'text', text: s, fontSize: fs, fontFamily: 'normal', containerId: container, strokeColor: INK })
  const line = (pts: [number, number][], head = false, color = LINE) => {
    const [x0, y0] = pts[0]
    els.push({ id: nid(), type: 'line', x: x0, y: y0, points: pts.map(([x, y]) => [x - x0, y - y0]), strokeColor: color, strokeWidth: 1, roughness: 0, startArrowhead: null, endArrowhead: head ? 'arrow' : null })
  }

  let w = 0, h = 0
  switch (pic.kind) {
    case 'token': {
      let x = PAD
      pic.pieces.forEach((p, i) => {
        const cw = Math.max(36, tw(p, 14) + 18)
        label(rect(x, PAD, cw, 32, FILLS[i % FILLS.length]), p, 14)
        x += cw + 6
      })
      text(x + 4, PAD + 7, '→', 14, MUTED)
      const ids = '[' + pic.ids.join(', ') + ']'
      text(x + 26, PAD + 7, ids)
      w = x + 26 + tw(ids, 14) + PAD
      h = 32 + PAD * 2
      break
    }
    case 'vector': {
      const lw = Math.max(...pic.rows.map((r) => tw(r.label, 13))) + 8
      let y = PAD
      for (const r of pic.rows) {
        text(PAD, y + 7, r.label, 13, MUTED)
        r.values.forEach((v, i) => label(rect(PAD + lw + i * 52, y, 48, 28, v < 0 ? FILLS[3] : FILLS[0]), fmt(v)))
        w = Math.max(w, PAD + lw + r.values.length * 52 - 4 + PAD)
        y += 36
      }
      h = y - 8 + PAD
      break
    }
    case 'network': {
      const D = 14, col = 64, row = 26
      const tallest = Math.max(...pic.layers)
      const at = pic.layers.map((k, l) => Array.from({ length: k }, (_, i) => [PAD + l * col, PAD + (tallest - k) * row / 2 + i * row] as [number, number]))
      for (let l = 0; l + 1 < at.length; l++) for (const a of at[l]) for (const b of at[l + 1]) line([[a[0] + D, a[1] + D / 2], [b[0], b[1] + D / 2]])
      at.forEach((layer, l) => layer.forEach(([x, y]) => {
        const fill = l === 0 ? FILLS[0] : l === at.length - 1 ? FILLS[1] : '#ffffff'
        els.push({ id: nid(), type: 'ellipse', x, y, width: D, height: D, backgroundColor: fill, fillStyle: 'solid', strokeColor: INK, strokeWidth: 1, roughness: 0 })
      }))
      w = PAD * 2 + (pic.layers.length - 1) * col + D
      h = PAD * 2 + (tallest - 1) * row + D
      break
    }
    case 'dot': {
      const x0 = PAD + 22
      pic.a.forEach((v, i) => label(rect(x0 + i * 44, PAD, 40, 28, FILLS[0]), fmt(v)))
      pic.b.forEach((v, i) => label(rect(x0 + i * 44, PAD + 34, 40, 28, FILLS[1]), fmt(v)))
      text(PAD, PAD + 6, 'a', 13, MUTED)
      text(PAD, PAD + 40, 'b', 13, MUTED)
      const sum = pic.a.map((v, i) => fmt(v) + '·' + fmt(pic.b[i])).join(' + ') + ' = ' + fmt(dotProduct(pic.a, pic.b))
      text(PAD, PAD + 72, sum, 13)
      w = Math.max(x0 + pic.a.length * 44 - 4, PAD + tw(sum, 13)) + PAD
      h = PAD + 72 + 17 + PAD
      break
    }
    case 'bars': {
      const pct = softmaxPercents(pic.scores)
      const max = Math.max(...pic.scores.map(Math.abs), 1e-9)
      const base = PAD + 64
      const bar = (x: number, v: number, top: number, fill: string, under: string) => {
        const bh = Math.max(4, Math.round(Math.abs(v) / top * 64))
        rect(x, base - bh, 24, bh, fill)
        text(x + 12 - tw(under, 12) / 2, base + 6, under, 12, MUTED)
      }
      pic.scores.forEach((s, i) => bar(PAD + i * 32, s, max, FILLS[0], fmt(s)))
      const mid = PAD + pic.scores.length * 32 + 8
      text(mid, base - 40, 'softmax', 12, MUTED)
      line([[mid, base - 18], [mid + tw('softmax', 12), base - 18]], true, MUTED)
      const right = mid + tw('softmax', 12) + 16
      pct.forEach((p, i) => bar(right + i * 36, p, 100, FILLS[2], p + '%'))
      w = right + pct.length * 36 - 12 + PAD
      h = base + 6 + 15 + PAD
      if (pic.labels) {
        pic.labels.forEach((l, i) => text(PAD + i * 32 + 12 - tw(l, 11) / 2, h - PAD + 2, l, 11, MUTED))
        h += 16
      }
      break
    }
    case 'loop': {
      const cw = Math.max(...pic.steps.map((s) => tw(s, 13))) + 18
      let x = PAD
      pic.steps.forEach((s, i) => {
        label(rect(x, PAD, cw, 28, i === 1 ? FILLS[3] : FILLS[1]), s)
        if (i + 1 < pic.steps.length) line([[x + cw + 2, PAD + 14], [x + cw + 22, PAD + 14]], true, MUTED)
        x += cw + 24
      })
      const last = x - 24
      line([[last - cw / 2, PAD + 30], [last - cw / 2, PAD + 46], [PAD + cw / 2, PAD + 46], [PAD + cw / 2, PAD + 30]], true, MUTED)
      w = last + PAD
      h = PAD + 46 + PAD
      if (pic.losses?.length) {
        const top = Math.max(...pic.losses), low = Math.min(...pic.losses)
        const y0 = h + 4, sw = 110, sh = 34
        const pts = pic.losses.map((v, i) => [PAD + 40 + (i * sw) / (pic.losses!.length - 1), y0 + (top === low ? sh / 2 : ((top - v) / (top - low)) * sh)] as [number, number])
        text(PAD, y0 + sh / 2 - 8, 'loss', 12, MUTED)
        line(pts, false, '#e03131')
        const ends = fmt(pic.losses[0]) + ' → ' + fmt(pic.losses[pic.losses.length - 1])
        text(PAD + 40 + sw + 10, y0 + sh / 2 - 8, ends, 12, MUTED)
        w = Math.max(w, PAD + 40 + sw + 10 + tw(ends, 12) + PAD)
        h = y0 + sh + PAD
      }
      break
    }
    case 'grid': {
      const cell = Math.max(30, Math.max(...pic.tokens.map((t) => tw(t, 12))) + 6)
      const lw = Math.max(...pic.tokens.map((t) => tw(t, 12))) + 8
      const flat = pic.scores.flat()
      const top = Math.max(...flat), low = Math.min(...flat)
      pic.tokens.forEach((t, i) => {
        text(PAD + lw + i * cell + cell / 2 - tw(t, 12) / 2, PAD, t, 12, MUTED)
        text(PAD, PAD + 20 + i * cell + cell / 2 - 7, t, 12, MUTED)
      })
      pic.scores.forEach((r, i) => r.forEach((v, j) => {
        const k = top === low ? 1 : Math.min(3, Math.floor(((v - low) / (top - low)) * 4))
        rect(PAD + lw + j * cell, PAD + 20 + i * cell, cell, cell, SHADES[k])
      }))
      w = PAD + lw + pic.tokens.length * cell + PAD
      h = PAD + 20 + pic.tokens.length * cell + PAD
      break
    }
  }
  const frame: El = { id: frameId, type: 'rectangle', x: 0, y: 0, width: Math.ceil(w), height: Math.ceil(h), backgroundColor: '#ffffff', fillStyle: 'solid', strokeColor: 'transparent', strokeWidth: 1, roughness: 0 }
  return { w: frame.width as number, h: frame.height as number, els: [frame, ...els].map((e) => ({ ...e, groupIds: group })) }
}
