// Notebooks drawn on the canvas (captain drive handoffs/notebook-spec.md, "Canvas performance"). The live card mounts
// only on screen at a readable zoom, so the canvas draws every notebook as a static card: the title, the first lines of
// each cell in the code font and their outputs. The same drawing shows at low zoom, off screen, in the minimap's
// snapshots and in board_snapshot. Like canvas/fileCard.ts, it draws in the element's own box in world units.
import { fitText } from '../../canvas/fileCard'
import { fontString } from '../../canvas/shapes'
import type { NotebookElement, NotebookOutputElement } from '../../canvas/types'
import type { NbCell, NbOutput, NotebookDoc } from '../../../shared/notebook'
import { drawCovered } from '../../embeds/covered'
import { notebookDoc, notebooksChanged } from './docs'

// light-mode token values (tokens.css): the canvas stores light colours and dark mode inverts them
const SURFACE = '#FFFFFF'
const PANEL = '#F7F7F4'
const LINE = 'rgba(0, 0, 0, 0.10)'
const INK = '#000000'
const INK_2 = '#3A3A37'
const MUTED = '#6B6B68'
const DANGER = '#D3040E'

/** A new notebook card's size in world units. */
export const NOTEBOOK_CARD = { width: 560, height: 420 }
/** The smallest and largest box an output dragged out of a card gets, in world units. */
export const OUTPUT_BOX = { minW: 120, minH: 48, maxW: 960, maxH: 720, pad: 12 }

const TITLE_H = 40
const PAD = 12
const GUTTER = 36
const LH = 18
const SOURCE_LINES = 4
const OUTPUT_LINES = 3
const THUMB_H = 120

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
export const stripAnsi = (s: string) => s.replace(ANSI, '')
const joined = (v: unknown) => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '')

const texts = new WeakMap<NbOutput, string>()
const textLines = new WeakMap<NbOutput, string[]>()

/** What an output says as plain text: a stream, an error's first line, or a result's text/plain. Read once per output object, as a long stream is split and joined. */
export function outputText(o: NbOutput): string {
  let t = texts.get(o)
  if (t === undefined) texts.set(o, (t = readText(o)))
  return t
}

/** outputText's lines, with no blank ones at the end. */
export function outputLines(o: NbOutput): string[] {
  let l = textLines.get(o)
  if (!l) textLines.set(o, (l = outputText(o).replace(/\n+$/, '').split('\n')))
  return l
}

function readText(o: NbOutput): string {
  // a terminal keeps what each line wrote after its last \r (a progress bar's last frame); the live card does the rest
  if (o.output_type === 'stream') return stripAnsi(o.text).split('\n').map((l) => l.slice(l.lastIndexOf('\r', l.length - 2) + 1)).join('\n')
  if (o.output_type === 'error') return o.ename + ': ' + stripAnsi(o.evalue)
  return stripAnsi(joined(o.data['text/plain']))
}

/** An output's PNG or JPEG as a data URL, or null. */
export function outputImage(o: NbOutput): string | null {
  if (o.output_type !== 'execute_result' && o.output_type !== 'display_data') return null
  for (const mime of ['image/png', 'image/jpeg']) {
    const b64 = joined(o.data[mime]).replace(/\s+/g, '')
    if (b64) return 'data:' + mime + ';base64,' + b64
  }
  return null
}

type Decoded = { state: 'loading' | 'ready' | 'error'; img: HTMLImageElement; dark?: HTMLCanvasElement }
const images = new Map<string, Decoded>()
/** Goes up as output images decode, so a covered card's copy is made again with them. */
let decodes = 0

/** An output image ready to draw, inverted first in dark mode as canvas/images.ts does; null while it decodes. */
function decoded(url: string, dark: boolean): CanvasImageSource | null {
  let e = images.get(url)
  if (!e) {
    const img = new Image()
    const entry: Decoded = { state: 'loading', img }
    e = entry
    images.set(url, entry)
    img.src = url
    img.decode().then(() => { entry.state = 'ready'; decodes++; notebooksChanged() }, () => { entry.state = 'error' })
  }
  if (e.state !== 'ready') return null
  if (!dark) return e.img
  if (!e.dark) {
    const c = document.createElement('canvas')
    c.width = e.img.naturalWidth || 1
    c.height = e.img.naturalHeight || 1
    const g = c.getContext('2d')!
    g.filter = 'invert(100%) hue-rotate(180deg)'
    g.drawImage(e.img, 0, 0)
    e.dark = c
  }
  return e.dark
}

function card(ctx: CanvasRenderingContext2D, w: number, h: number, r: number) {
  ctx.setLineDash([])
  ctx.fillStyle = SURFACE
  ctx.strokeStyle = LINE
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(r, w / 4, h / 4))
  ctx.fill()
  ctx.stroke()
  ctx.beginPath()
  ctx.roundRect(0, 0, w, h, Math.min(r, w / 4, h / 4))
  ctx.clip()
}

/** Draw outputs from y down, at most to bottom; the y after them. */
function drawOutputs(ctx: CanvasRenderingContext2D, outputs: NbOutput[], x: number, y: number, w: number, bottom: number, dark: boolean, lines: number) {
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  for (const o of outputs) {
    if (y >= bottom) break
    const url = outputImage(o)
    if (url) {
      const src = decoded(url, dark)
      const iw = (src as HTMLImageElement | null)?.naturalWidth || (src as HTMLCanvasElement | null)?.width || 4
      const ih = (src as HTMLImageElement | null)?.naturalHeight || (src as HTMLCanvasElement | null)?.height || 3
      const room = Math.min(bottom - y, lines === Infinity ? bottom - y : THUMB_H)
      const s = Math.min(w / iw, room / ih)
      if (src && s > 0) ctx.drawImage(src, x, y, iw * s, ih * s)
      y += ih * s + 6
      continue
    }
    ctx.font = fontString({ fontSize: 12, fontFamily: 'code' })
    ctx.fillStyle = o.output_type === 'error' ? DANGER : INK_2
    const text = outputLines(o)
    for (let i = 0; i < Math.min(lines, text.length); i++) {
      if (y + LH > bottom) return y
      ctx.fillText(fitText(ctx, text[i], w), x, y + LH / 2)
      y += LH
    }
    y += 4
  }
  return y
}

function drawCell(ctx: CanvasRenderingContext2D, c: NbCell, y: number, w: number, bottom: number, dark: boolean) {
  const x = PAD + GUTTER, room = w - x - PAD
  const src = c.source.replace(/\n+$/, '').split('\n').slice(0, SOURCE_LINES)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  if (c.cell_type === 'markdown') {
    for (const line of src) {
      if (y + LH > bottom) return y
      const head = /^#{1,6}\s/.test(line)
      ctx.font = (head ? '600 ' : '400 ') + fontString({ fontSize: 13, fontFamily: 'normal' })
      ctx.fillStyle = INK
      ctx.fillText(fitText(ctx, line.replace(/^#{1,6}\s/, ''), room), x, y + LH / 2)
      y += LH
    }
    return y + 8
  }
  const boxH = src.length * LH + 12
  ctx.fillStyle = PANEL
  ctx.beginPath()
  ctx.roundRect(x, y, room, boxH, 8)
  ctx.fill()
  ctx.font = fontString({ fontSize: 11, fontFamily: 'code' })
  ctx.fillStyle = MUTED
  ctx.textAlign = 'right'
  ctx.fillText('[' + (c.execution_count ?? ' ') + ']', x - 8, y + 6 + LH / 2)
  ctx.textAlign = 'left'
  ctx.font = fontString({ fontSize: 12, fontFamily: 'code' })
  ctx.fillStyle = INK_2
  src.forEach((line, i) => ctx.fillText(fitText(ctx, line, room - 16), x + 8, y + 6 + i * LH + LH / 2))
  y += boxH + 6
  return drawOutputs(ctx, c.outputs ?? [], x, y, room, bottom, dark, OUTPUT_LINES) + 6
}

/** A notebook card in its own box (0, 0, width, height); the caller has set the element's transform. */
export function drawNotebookCard(ctx: CanvasRenderingContext2D, el: NotebookElement, dark: boolean) {
  const doc = notebookDoc(el.notebookId)
  drawCovered(ctx, el, 20 * (el.scale ?? 1), (g) => notebookPicture(g, el, doc, dark), doc, dark, decodes, el.title, el.scale, el.notInCopy)
}

function notebookPicture(ctx: CanvasRenderingContext2D, el: NotebookElement, doc: NotebookDoc | null, dark: boolean) {
  const k = el.scale ?? 1
  const w = el.width / k, h = el.height / k
  ctx.save()
  ctx.scale(k, k)
  card(ctx, w, h, 20)
  ctx.font = '600 ' + fontString({ fontSize: 14, fontFamily: 'normal' })
  ctx.fillStyle = INK
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(fitText(ctx, doc?.title || el.title || 'Untitled notebook', w - 2 * PAD), PAD + 4, TITLE_H / 2)
  ctx.fillStyle = LINE
  ctx.fillRect(0, TITLE_H, w, 1)
  let y = TITLE_H + PAD
  if (el.notInCopy) {
    ctx.font = fontString({ fontSize: 13, fontFamily: 'normal' })
    ctx.fillStyle = MUTED
    ctx.fillText(fitText(ctx, 'This notebook was not in the copy.', w - 2 * PAD), PAD + 4, y + 10)
    return ctx.restore()
  }
  const cells = doc?.cells.length ? doc.cells : [{ id: '', cell_type: 'code', source: '', metadata: {} } as NbCell]
  for (const c of cells) {
    if (y >= h - PAD) break
    y = drawCell(ctx, c, y, w, h - PAD, dark)
  }
  ctx.restore()
}

/** One cell's outputs dragged out of a notebook, in its own box; the caller has set the element's transform. */
export function drawNotebookOutput(ctx: CanvasRenderingContext2D, el: NotebookOutputElement, dark: boolean) {
  const cell = notebookDoc(el.notebookId)?.cells.find((c) => c.id === el.cellId)
  drawCovered(ctx, el, 20, (g) => outputPicture(g, el, cell?.outputs ?? [], dark), cell, dark, decodes)
}

function outputPicture(ctx: CanvasRenderingContext2D, el: NotebookOutputElement, outputs: NbOutput[], dark: boolean) {
  const w = el.width, h = el.height
  ctx.save()
  card(ctx, w, h, 20)
  const p = OUTPUT_BOX.pad
  if (outputs.length) drawOutputs(ctx, outputs, p, p, w - 2 * p, h - p, dark, Infinity)
  else {
    ctx.font = fontString({ fontSize: 12, fontFamily: 'normal' })
    ctx.fillStyle = MUTED
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(fitText(ctx, 'No output yet', w - 2 * p), w / 2, h / 2)
  }
  ctx.restore()
}
