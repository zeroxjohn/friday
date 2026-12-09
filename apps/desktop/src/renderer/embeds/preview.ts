// A graph as a still picture on the canvas: the card, its title, axes and the curves, sampled. It is what the board's
// thumbnail, the minimap and board_snapshot (what an agent sees) show, and what sits under the live view while it loads.
// The live view (GraphView.tsx) covers it on screen.
import type { GraphElement, MatrixElement } from '../canvas/types'
import { matrixScale, scaleAt } from '../../shared/matrixSpec'
import { drawCovered } from './covered'
import { checkedMatrix, matrixLayout } from './MatrixView'
import type { GraphColor } from '../../shared/graphSpec'
import { compileGraph, graphLayout, resolveGraph } from './model'

/** The light theme's design tokens for each graph colour (tokens.css). The canvas inverts itself in dark mode. */
export const PREVIEW_COLORS: Record<GraphColor, string> = {
  blue: '#004BFF', red: '#D3040E', orange: '#CC4B03', green: '#00792C', purple: '#660199', gray: '#6B6B68', ink: '#000000',
}
const SAMPLES = 96

export const drawGraphPreview = (ctx: CanvasRenderingContext2D, el: GraphElement) =>
  drawCovered(ctx, el, 20, (g) => graphPicture(g, el), el.spec, el.state)

function graphPicture(ctx: CanvasRenderingContext2D, el: GraphElement) {
  const w = el.width, h = el.height
  ctx.save()
  ctx.textAlign = 'left'
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(20, w / 4, h / 4))
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)'
  ctx.lineWidth = 1
  ctx.stroke()
  const compiled = compileGraph(el.spec)
  if (!compiled.ok) {
    ctx.fillStyle = '#D3040E'
    ctx.font = '13px "Inter Variable", sans-serif'
    ctx.fillText('Graph spec error', 16, 28)
    ctx.restore()
    return
  }
  const r = resolveGraph(compiled.c, el.state)
  const spec = r.spec
  const L = graphLayout(spec, w, h)
  if (L.title) {
    ctx.fillStyle = '#000000'
    ctx.font = '500 15px "Inter Variable", sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillText(spec.title!.replace(/\$/g, ''), L.title.x, L.title.h / 2 + 4, L.title.w)
  }
  const p = L.plot
  const [x0, x1] = spec.x, [y0, y1] = spec.y
  const sx = (x: number) => p.x + ((x - x0) / (x1 - x0)) * p.w
  const sy = (y: number) => p.y + p.h - ((y - y0) / (y1 - y0)) * p.h
  ctx.beginPath()
  ctx.rect(p.x, p.y, p.w, p.h)
  ctx.clip()
  ctx.strokeStyle = '#6B6B68'
  ctx.lineWidth = 1
  ctx.beginPath()
  if (x0 < 0 && x1 > 0) { ctx.moveTo(sx(0), p.y); ctx.lineTo(sx(0), p.y + p.h) }
  if (y0 < 0 && y1 > 0) { ctx.moveTo(p.x, sy(0)); ctx.lineTo(p.x + p.w, sy(0)) }
  ctx.stroke()
  const curve = (pts: [number, number][], color: GraphColor | undefined, dashed: boolean) => {
    ctx.beginPath()
    let pen = false
    for (const [x, y] of pts) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 1e6) { pen = false; continue }
      if (pen) ctx.lineTo(sx(x), sy(y))
      else { ctx.moveTo(sx(x), sy(y)); pen = true }
    }
    ctx.setLineDash(dashed ? [6, 5] : [])
    ctx.strokeStyle = PREVIEW_COLORS[color ?? 'blue']
    ctx.lineWidth = 2.5
    ctx.stroke()
  }
  ;(spec.plots ?? []).forEach((plot, i) => {
    const f = r.fn(i), xy = r.xy(i)
    if (plot.kind === 'function' && f) {
      const [a, b] = plot.domain ?? spec.x
      curve(Array.from({ length: SAMPLES + 1 }, (_, k) => { const x = a + ((b - a) * k) / SAMPLES; return [x, f(x)] as [number, number] }), plot.color, plot.style === 'dashed')
    } else if (plot.kind === 'parametric' && xy) {
      const [a, b] = plot.t
      curve(Array.from({ length: SAMPLES + 1 }, (_, k) => xy(a + ((b - a) * k) / SAMPLES)), plot.color, plot.style === 'dashed')
    } else if (plot.kind === 'series') {
      curve(plot.y.map((y, k) => [plot.x?.[k] ?? k, y] as [number, number]), plot.color, plot.style === 'dashed')
    }
  })
  ctx.setLineDash([])
  for (const pt of r.points) {
    ctx.beginPath()
    ctx.arc(sx(pt.at[0]), sy(pt.at[1]), 4.5, 0, Math.PI * 2)
    ctx.fillStyle = PREVIEW_COLORS[pt.color]
    ctx.fill()
  }
  ctx.restore()
}

/** One channel of a light-theme colour mixed into white by t: the canvas's copy of the live view's color-mix. */
const mix = (hex: string, t: number) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return 'rgb(' + c.map((v) => Math.round(255 + (v - 255) * t)).join(',') + ')'
}

export const drawMatrixPreview = (ctx: CanvasRenderingContext2D, el: MatrixElement) =>
  drawCovered(ctx, el, 20, (g) => matrixPicture(g, el), el.spec)

function matrixPicture(ctx: CanvasRenderingContext2D, el: MatrixElement) {
  const w = el.width, h = el.height
  ctx.save()
  ctx.textAlign = 'left'
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(20, w / 4, h / 4))
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)'
  ctx.lineWidth = 1
  ctx.stroke()
  const checked = checkedMatrix(el.spec)
  if (!checked.ok) { ctx.restore(); return }
  const s = checked.spec
  const L = matrixLayout(s, w, h)
  const sc = matrixScale(s)
  if (s.title) {
    ctx.fillStyle = '#000000'
    ctx.font = '500 15px "Inter Variable", sans-serif'
    ctx.textBaseline = 'middle'
    ctx.fillText(s.title.replace(/\$/g, ''), 16, 22, w - 24)
  }
  s.values.forEach((row, i) => row.forEach((v, j) => {
    const t = scaleAt(sc, v)
    ctx.fillStyle = mix(t < 0 ? PREVIEW_COLORS.red : PREVIEW_COLORS.blue, Math.abs(t))
    ctx.fillRect(L.grid.x + j * L.cw, L.grid.y + i * L.ch, L.cw + 0.5, L.ch + 0.5)
  }))
  ctx.restore()
}
