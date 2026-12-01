// The snapshot link viewer (docs/share.md): friday.jxhn.xyz/s/<id> in any browser. It draws the frozen board with the
// canvas's own renderer (canvas/render.ts), read-only: drag or scroll to pan, pinch or ⌘-scroll to zoom. Files come from
// friday-api's /v1/s/<id>/f/<name>. Live parts (graphs, notebooks, web pages) are drawn as the canvas draws them when
// they are not live, with a "Frozen" chip. Built by apps/api/scripts/build-client.mjs into apps/api/public/viewer.
import '../renderer/styles/tokens.css'
import '../renderer/styles/app.css'
import './viewer.css'
import { onImagesChanged, setFileSource } from '../renderer/canvas/images'
import { laidOut } from '../renderer/canvas/layout'
import { isLive } from '../renderer/canvas/live'
import { cachedBounds, renderStatic } from '../renderer/canvas/render'
import type { Element, Viewport } from '../renderer/canvas/types'
import { onEmbedsLoaded } from '../renderer/embeds/load'

interface Shared { id: string; title: string; ownerName: string; frozenAt: number; allowImport: boolean; elements: string[]; files: string[] }

const MIN_ZOOM = 0.1, MAX_ZOOM = 8
const svg = (body: string) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
const ICON = {
  minus: svg('<path d="M5 12h14"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  download: svg('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>'),
  eye: svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  snow: svg('<path d="M12 2v20M4.9 7l14.2 10M4.9 17 19.1 7"/>'),
}

const dark = matchMedia('(prefers-color-scheme: dark)')
const setTheme = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light' }
setTheme()

const root = document.getElementById('root')!
const id = location.pathname.split('/')[2] ?? ''
const text = (s: string) => { const d = document.createElement('div'); d.textContent = s; return d.innerHTML }

function fail(message: string) {
  root.innerHTML = `<div class="vw-gone"><p class="welcome-label"><span class="sq"></span>FRIDAY</p><h1>${text(message)}</h1><p>Ask the person who shared it for a new link.</p></div>`
}

async function main() {
  let res: Response
  try {
    res = await fetch('/v1/s/' + encodeURIComponent(id))
  } catch {
    return fail('friday could not reach this link. Check your connection and reload.')
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
    return fail(body?.error?.message ?? 'This link was revoked, or never existed.')
  }
  show((await res.json()) as Shared)
}

function show(s: Shared) {
  const names = new Set(s.files)
  setFileSource((fileId, which) => {
    const pick = which === 'display'
      ? [fileId + '-render.webp', fileId + '-p1.png'].find((n) => names.has(n)) ?? s.files.find((n) => n.startsWith(fileId + '.'))
      : which === 'original' ? s.files.find((n) => n.startsWith(fileId + '.')) : fileId + '-' + which + '.png'
    return `/v1/s/${encodeURIComponent(s.id)}/f/${pick ?? 'missing'}`
  })
  const elements = laidOut(s.elements.map((e) => JSON.parse(e) as Element))
  const frozen = new Date(s.frozenAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

  root.innerHTML = `
    <main class="vw">
      <canvas class="canvas-static vw-canvas" aria-label="${text(s.title)}, a frozen friday board"></canvas>
      <div class="vw-chips"></div>
      <header class="vw-bar">
        <div class="vw-id">
          <span class="vw-mark"><span class="sq"></span>FRIDAY</span>
          <span class="vw-sep"></span>
          <h1 class="vw-title">${text(s.title)}</h1>
          <span class="vw-meta">${s.ownerName ? text(s.ownerName) + ' · ' : ''}frozen ${text(frozen)}</span>
        </div>
        ${s.allowImport ? `<a class="vw-btn" href="friday://import?snapshot=${encodeURIComponent(s.id)}" title="Opens friday and makes your own copy of this board">${ICON.download}Import a copy</a>` : ''}
      </header>
      <footer class="bottom-left">
        <div class="pill-group" role="group" aria-label="Zoom">
          <button class="chip-btn" data-zoom="-1" aria-label="Zoom out">${ICON.minus}</button>
          <button class="zoom-value" data-zoom="fit" aria-label="Fit the board" title="Fit the board"></button>
          <button class="chip-btn" data-zoom="1" aria-label="Zoom in">${ICON.plus}</button>
        </div>
      </footer>
      <div class="vw-viewonly">${ICON.eye}View only</div>
    </main>`

  const canvas = root.querySelector<HTMLCanvasElement>('.vw-canvas')!
  const chips = root.querySelector<HTMLDivElement>('.vw-chips')!
  const zoomValue = root.querySelector<HTMLButtonElement>('.zoom-value')!
  const ctx = canvas.getContext('2d')!
  let vp: Viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
  let w = 0, h = 0, frame = 0

  const draw = () => {
    frame = 0
    const dpr = devicePixelRatio || 1
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    renderStatic(ctx, elements, vp, w, h, dpr, { dark: dark.matches })
    zoomValue.textContent = Math.round(vp.zoom * 100) + '%'
    chips.innerHTML = elements.filter(isLive).map((e) => {
      const x = (e.x + vp.scrollX) * vp.zoom, y = (e.y + vp.scrollY) * vp.zoom, ew = e.width * vp.zoom, eh = e.height * vp.zoom
      if (ew < 180 || eh < 90 || x + ew < 0 || y + eh < 0 || x > w || y > h) return ''
      return `<span class="vw-frozen" style="left:${x + 10}px;top:${y + eh - 40}px">${ICON.snow}<b>Frozen</b> · live in friday</span>`
    }).join('')
  }
  const redraw = () => { frame ||= requestAnimationFrame(draw) }

  const fit = () => {
    if (!elements.length) { vp = { scrollX: w / 2, scrollY: h / 2, zoom: 1 }; return redraw() }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const e of elements) {
      const b = cachedBounds(e)
      minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY)
    }
    const pad = 96
    const zoom = Math.min(1, Math.max(MIN_ZOOM, Math.min((w - pad * 2) / (maxX - minX || 1), (h - pad * 2) / (maxY - minY || 1))))
    vp = { zoom, scrollX: w / 2 / zoom - (minX + maxX) / 2, scrollY: h / 2 / zoom - (minY + maxY) / 2 }
    redraw()
  }

  const zoomAt = (next: number, sx: number, sy: number) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))
    const wx = sx / vp.zoom - vp.scrollX, wy = sy / vp.zoom - vp.scrollY
    vp = { zoom, scrollX: sx / zoom - wx, scrollY: sy / zoom - wy }
    redraw()
  }

  const size = () => { w = innerWidth; h = innerHeight; canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; redraw() }
  addEventListener('resize', size)
  size()
  fit()

  root.querySelectorAll<HTMLButtonElement>('[data-zoom]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.zoom === 'fit') return fit()
    zoomAt(vp.zoom * (b.dataset.zoom === '1' ? 1.25 : 0.8), w / 2, h / 2)
  }))
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) return zoomAt(vp.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY)
    vp = { ...vp, scrollX: vp.scrollX - e.deltaX / vp.zoom, scrollY: vp.scrollY - e.deltaY / vp.zoom }
    redraw()
  }, { passive: false })

  // drag pans; two fingers pinch about their midpoint
  const pointers = new Map<number, { x: number; y: number }>()
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); canvas.dataset.dragging = '' })
  canvas.addEventListener('pointermove', (e) => {
    const was = pointers.get(e.pointerId)
    if (!was) return
    const before = [...pointers.values()]
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (before.length === 2) {
      const after = [...pointers.values()]
      const dist = (p: typeof before) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1
      zoomAt(vp.zoom * dist(after) / dist(before), (after[0].x + after[1].x) / 2, (after[0].y + after[1].y) / 2)
      return
    }
    vp = { ...vp, scrollX: vp.scrollX + (e.clientX - was.x) / vp.zoom, scrollY: vp.scrollY + (e.clientY - was.y) / vp.zoom }
    redraw()
  })
  const up = (e: PointerEvent) => { pointers.delete(e.pointerId); if (!pointers.size) delete canvas.dataset.dragging }
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('pointercancel', up)

  onImagesChanged(redraw)
  onEmbedsLoaded(redraw)
  dark.addEventListener('change', () => { setTheme(); redraw() })
  void document.fonts.ready.then(redraw)
  document.fonts.addEventListener('loadingdone', redraw)
}

void main()
