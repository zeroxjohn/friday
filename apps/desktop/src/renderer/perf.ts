import { BoardSync } from './boards/sync'
import type { Editor } from './canvas/editor'
import { newId, newSeed } from './canvas/scene'
import type { Element, Point } from './canvas/types'

/** Deterministic board of n mixed elements, spread over a large area like a real busy board. */
export function generateBoard(n: number, seed = 7): Element[] {
  let s = seed
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  const colors = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00']
  const fills = ['transparent', 'transparent', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99']
  const types = ['rectangle', 'rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text'] as const
  const cols = Math.ceil(Math.sqrt(n * 1.6))
  const out: Element[] = []
  for (let i = 0; i < n; i++) {
    const type = types[Math.floor(rnd() * types.length)]
    const x = (i % cols) * 160 + rnd() * 40, y = Math.floor(i / cols) * 140 + rnd() * 40
    const w = 60 + rnd() * 80, h = 40 + rnd() * 70
    const base = {
      id: newId(), x, y, width: w, height: h, angle: rnd() < 0.15 ? rnd() * 0.6 : 0, seed: newSeed(), version: 1,
      strokeColor: colors[Math.floor(rnd() * colors.length)], backgroundColor: fills[Math.floor(rnd() * fills.length)],
      fillStyle: (rnd() < 0.5 ? 'hachure' : 'solid') as 'hachure' | 'solid', strokeWidth: rnd() < 0.7 ? 2 : 1,
      strokeStyle: 'solid' as const, roughness: 1, opacity: 100, rounded: rnd() < 0.5, groupIds: [], locked: false,
    }
    if (type === 'arrow' || type === 'line') {
      out.push({ ...base, type, backgroundColor: 'transparent', points: [[0, 0], [w * 0.5, h * 0.2], [w, h]], startArrowhead: null, endArrowhead: type === 'arrow' ? 'arrow' : null })
    } else if (type === 'freedraw') {
      const pts: Point[] = []
      for (let k = 0; k < 40; k++) pts.push([(k / 39) * w, h / 2 + Math.sin(k / 4) * h * 0.4])
      out.push({ ...base, type, backgroundColor: 'transparent', points: pts, pressures: pts.map(() => 0.5) })
    } else if (type === 'text') {
      out.push({ ...base, type, backgroundColor: 'transparent', text: 'Queue consumer\nretries: 3', fontSize: 20, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25, width: 140, height: 50 })
    } else {
      out.push({ ...base, type })
    }
  }
  return out
}

const raf = () => new Promise<number>((r) => requestAnimationFrame(r))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const stats = (xs: number[]) => {
  const a = [...xs].sort((p, q) => p - q)
  const q = (p: number) => a[Math.min(a.length - 1, Math.floor(p * a.length))]
  return { n: a.length, mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +a[a.length - 1].toFixed(2) }
}

/** Measure a run of frames: per-frame canvas render time and the interval between frames. */
async function measure(editor: Editor, frames: number, each: (i: number) => void) {
  editor.renderTimes = []
  const intervals: number[] = []
  let last = await raf()
  for (let i = 0; i < frames; i++) {
    each(i)
    const t = await raf()
    intervals.push(t - last)
    last = t
  }
  await raf()
  return { render: stats(editor.renderTimes), frameInterval: stats(intervals), drawn: editor.lastDrawn }
}

async function memory() {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
  return m ? Math.round(m.usedJSHeapSize / 1024) : null
}

export async function runPerf(editor: Editor) {
  const f = window.fridayDesktop!.perf
  await raf()
  await raf()
  f.mark('firstFrame')
  const mode = new URLSearchParams(location.search).get('scene') || 'startup'
  if (mode === 'startup') {
    await sleep(5000)
    await f.report({ mode, jsHeapKB: await memory() })
    f.quit()
    return
  }
  if (mode === 'boards') return boardsPerf(editor)
  const n = Number(mode) || 2000
  const board = generateBoard(n)
  const t0 = performance.now()
  editor.load(board)
  await raf()
  const loadMs = performance.now() - t0
  const canvas = document.querySelector('.canvas-overlay') as HTMLCanvasElement
  const rect = canvas.getBoundingClientRect()
  const results: Record<string, unknown> = { mode, elements: n, loadMs: +loadMs.toFixed(1), viewport: { w: rect.width, h: rect.height, dpr: devicePixelRatio } }

  // idle with the board loaded
  await sleep(4000)
  results.idleJsHeapKB = await memory()
  await f.report({ ...results, phase: 'idle-2k' })

  // pan at fit-to-screen: every element is on screen
  editor.zoomToFit()
  await raf()
  results.panAllVisible = await measure(editor, 240, (i) => editor.scrollBy(Math.sin(i / 20) * 6, Math.cos(i / 25) * 4))

  // pan at 100%: a window into the board, culling does most of the work
  editor.resetZoom()
  await raf()
  results.pan100 = await measure(editor, 240, () => editor.scrollBy(-8, -3))

  // draw a freehand stroke over the board at fit zoom, through real pointer events
  editor.zoomToFit()
  editor.setTool('freedraw')
  await raf()
  const ev = (type: string, x: number, y: number) =>
    canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: rect.left + x, clientY: rect.top + y, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, pressure: 0.5 }))
  ev('pointerdown', 200, rect.height / 2)
  results.drawAllVisible = await measure(editor, 240, (i) => ev('pointermove', 200 + i * 3, rect.height / 2 + Math.sin(i / 10) * 120))
  ev('pointerup', 200 + 240 * 3, rect.height / 2)

  // same at 100% zoom
  editor.resetZoom()
  editor.setTool('freedraw')
  await raf()
  ev('pointerdown', 200, rect.height / 2)
  results.draw100 = await measure(editor, 240, (i) => ev('pointermove', 200 + i * 3, rect.height / 2 + Math.sin(i / 10) * 120))
  ev('pointerup', 200 + 240 * 3, rect.height / 2)

  // hover at fit zoom, every element on screen: the pointermove handler's own time per event, which is all hit
  // testing (selection tool, one element selected) or binding lookup (arrow tool)
  const hover = async (tool: 'selection' | 'arrow') => {
    editor.zoomToFit()
    editor.setTool(tool)
    if (tool === 'selection') editor.setSelection([board[Math.floor(n / 2)].id])
    await raf()
    const times: number[] = []
    for (let i = 0; i < 600; i++) {
      const x = 40 + ((i * 37) % Math.max(1, Math.floor(rect.width - 80))), y = 40 + ((i * 53) % Math.max(1, Math.floor(rect.height - 80)))
      const t0 = performance.now()
      canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect.left + x, clientY: rect.top + y, pointerId: 1, pointerType: 'mouse' }))
      times.push(performance.now() - t0)
    }
    return stats(times)
  }
  results.hoverSelect = await hover('selection')
  results.hoverArrow = await hover('arrow')

  // drag-move 1 selected element at fit zoom
  editor.zoomToFit()
  editor.setTool('selection')
  await raf()
  await f.report({ ...results, phase: 'done' })
  f.quit()
}

/**
 * Boards: two 2,000-element boards in the library (a throwaway database, see main/index.ts), then the real
 * open path (BoardSync.open: flush, IPC, SQLite read, JSON.parse, editor.load) to the first frame, switching
 * back and forth. Saves are timed on the same board: one element changed, and every element moved.
 */
async function boardsPerf(editor: Editor) {
  const f = window.fridayDesktop!.perf
  const api = window.fridayDesktop!.boards
  const sync = new BoardSync(editor, () => {})
  const results: Record<string, unknown> = { mode: 'boards', elements: 2000 }
  const createMs: number[] = []
  const ids: string[] = []
  for (const seed of [7, 11]) {
    const els = generateBoard(2000, seed)
    const t0 = performance.now()
    ids.push((await api.create({ title: 'perf ' + seed, elements: els })).id)
    createMs.push(performance.now() - t0)
  }
  results.createMs = createMs.map((x) => +x.toFixed(1))
  const ipc: number[] = []
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now()
    await api.open(ids[i % 2])
    ipc.push(performance.now() - t0)
  }
  results.ipcOpen = stats(ipc)
  const switches: number[] = []
  for (let i = 0; i < 21; i++) {
    const t0 = performance.now()
    await sync.open(ids[i % 2])
    await raf()
    switches.push(performance.now() - t0)
  }
  results.openFirst = +switches[0].toFixed(1)
  results.switchToFirstFrame = stats(switches.slice(1))
  // saves: one element changed, then all 2,000 moved (a select-all drag)
  const one = editor.scene.elements[1000]
  editor.scene.set({ ...one, x: one.x + 10, version: one.version + 1 })
  let t0 = performance.now()
  await sync.flush()
  results.saveOneMs = +(performance.now() - t0).toFixed(1)
  editor.scene.replaceAll(editor.scene.elements.map((e) => ({ ...e, x: e.x + 5, version: e.version + 1 })))
  t0 = performance.now()
  await sync.flush()
  results.saveAllMs = +(performance.now() - t0).toFixed(1)
  await f.report({ ...results, phase: 'boards' })
  f.quit()
}
