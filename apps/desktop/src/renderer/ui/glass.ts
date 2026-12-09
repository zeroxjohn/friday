// Internal Liquid Glass runtime (Gossamer Sheer): paints the 0.65px specular rim on all 8 approved chrome surfaces,
// attaches Chromium's subtle SVG feDisplacementMap backdrop bend to the 4 control surfaces (toolbar, 2 pills, minimap button) when under
// VAST (80,000 px²), and marks the root while the board pans or zooms (glass.css pauses the answer cards' blur then).
// Loaded lazily via import('./ui/glass') after first paint so entryJs and entryCss stay under budget.
import './glass.css'

export const VAST_AREA = 80_000
export const RIM_WIDTH = 0.65
export const RIM_POWER = 1.5
export const SHINE_LIGHT = 0.22
export const SHINE_DARK = 0.1
export const BEND_DEPTH_RATIO = 0.3
export const BEND_MAX_DEPTH = 36
export const BEND_STRENGTH = 1
export const CONTROL_BEND_ENABLED = true
export const GESTURE_IDLE_MS = 120

const CONTROL_SEL = '.toolbar-wrap .fd-mt-bar, .bottom-left .pill-group, .minimap-open'
const PANEL_SEL = '.panel.properties, .panel.agent-card, .sidebar, .acard, .minimap.panel'
const ALL_SEL = CONTROL_SEL + ', ' + PANEL_SEL
const SVG_NS = 'http://www.w3.org/2000/svg'
const SQRT1_2 = Math.SQRT1_2

export const isChromium = (ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') => /Chrom(e|ium)\//.test(ua)

export const bevelWidth = (w: number, h: number) => Math.min(BEND_MAX_DEPTH, BEND_DEPTH_RATIO * Math.min(w, h))

export const canBendControl = (w: number, h: number, ua?: string) =>
  CONTROL_BEND_ENABLED && w > 0 && h > 0 && w * h <= VAST_AREA && isChromium(ua)

/**
 * Signed inward distance `d` from the rounded-rectangle border (0 on edge, > 0 inside) and outward unit normal (nx, ny).
 */
export function roundedRectSdf(x: number, y: number, hw: number, hh: number, r: number): [d: number, nx: number, ny: number] {
  const sx = x < hw ? -1 : 1
  const sy = y < hh ? -1 : 1
  const qx = Math.abs(x - hw) - (hw - r)
  const qy = Math.abs(y - hh) - (hh - r)
  if (qx > 0 && qy > 0) {
    const len = Math.hypot(qx, qy) || 1
    return [r - len, sx * (qx / len), sy * (qy / len)]
  }
  if (qx > qy) return [r - qx, sx, 0]
  return [r - qy, 0, sy]
}

/** Specular rim alpha (0..1) for Gossamer Sheer: 0.65px width, 1 - (d / 0.65)^1.5 falloff, top-left light, TR/BL dark. */
export function rimAlpha(d: number, nx: number, ny: number, shine: number): number {
  if (d < 0 || d >= RIM_WIDTH) return 0
  const falloff = 1 - Math.pow(d / RIM_WIDTH, RIM_POWER)
  const dot = (-nx - ny) * SQRT1_2
  const dir = dot > 0 ? Math.pow(dot, 1.25) : 0.48 * Math.pow(-dot, 1.5)
  return falloff * dir * shine
}

/** Normalized bevel displacement along the inward normal for feDisplacementMap (0..1, smooth convex taper). */
export function bendProfile(d: number, bevel: number): number {
  if (d < 0 || d >= bevel || bevel <= 0) return 0
  const u = 1 - d / bevel
  return u * u
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')
  return ctx ? [c, ctx] : null
}

/** Side of one rim corner tile in device pixels: past the radius every edge pixel has the same normal. */
export const rimSlice = (r: number, dpr: number) => Math.max(1, Math.ceil(r * dpr))

/**
 * The rim of the smallest rounded square that holds all nine slices: rimSlice() pixels of corner each way and 1 pixel of
 * edge between them. The rim depends only on the distance to the border and its normal, so any size is this square with
 * the middle row and column stretched.
 */
export function rimSquare(r: number, dpr: number, shine: number): Uint8ClampedArray {
  const size = 2 * rimSlice(r, dpr) + 1
  const half = size / dpr / 2
  const alpha = new Uint8ClampedArray(size * size)
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const [d, nx, ny] = roundedRectSdf((px + 0.5) / dpr, (py + 0.5) / dpr, half, half, Math.min(r, half))
      alpha[py * size + px] = Math.round(rimAlpha(d, nx, ny, shine) * 255)
    }
  }
  return alpha
}

/** The slices of rimSquare() as [x, y, w, h], in the order of glass.css's background layers (the centre is empty). */
export function rimTiles(n: number): [x: number, y: number, w: number, h: number][] {
  const far = n + 1
  return [
    [0, 0, n, n], [far, 0, n, n], [0, far, n, n], [far, far, n, n], // corners: tl, tr, bl, br
    [n, 0, 1, n], [n, far, 1, n], [0, n, n, 1], [far, n, n, 1], // edges: top, bottom, left, right
  ]
}

const rimCache = new Map<string, string>()
const bendCache = new Map<string, string>()

function cachePut(map: Map<string, string>, key: string, value: string) {
  if (map.size >= 32) map.delete(map.keys().next().value!)
  map.set(key, value)
}

/** The 8 rim tiles as a background-image list. It depends on the radius, theme and pixel ratio, never on the size. */
function makeRim(r: number, dark: boolean, dpr: number): string {
  const key = `${r}x${dark ? 1 : 0}x${dpr}`
  const hit = rimCache.get(key)
  if (hit) return hit
  const n = rimSlice(r, dpr)
  const alpha = rimSquare(r, dpr, dark ? SHINE_DARK : SHINE_LIGHT)
  const urls: string[] = []
  for (const [x, y, w, h] of rimTiles(n)) {
    const pair = makeCanvas(w, h)
    if (!pair) return ''
    const [c, ctx] = pair
    const img = ctx.createImageData(w, h)
    for (let i = 0; i < w * h; i++) {
      const a = alpha[(y + Math.floor(i / w)) * (2 * n + 1) + x + (i % w)]
      if (a) img.data.set([255, 255, 255, a], i * 4)
    }
    ctx.putImageData(img, 0, 0)
    urls.push(`url("${c.toDataURL('image/png')}")`)
  }
  const value = urls.join(', ')
  cachePut(rimCache, key, value)
  return value
}

function makeBendUrl(w: number, h: number, r: number): string {
  const key = `${w}x${h}x${r}`
  const hit = bendCache.get(key)
  if (hit) return hit
  const pair = makeCanvas(w, h)
  if (!pair) return ''
  const [c, ctx] = pair
  const img = ctx.createImageData(w, h)
  const data = img.data
  const hw = w / 2, hh = h / 2, rad = Math.min(r, hw, hh)
  const bevel = bevelWidth(w, h)
  for (let py = 0; py < h; py++) {
    const y = py + 0.5
    for (let px = 0; px < w; px++) {
      const x = px + 0.5
      const [d, nx, ny] = roundedRectSdf(x, y, hw, hh, rad)
      const mag = bendProfile(d, bevel)
      const i = (py * w + px) * 4
      // pull pixels slightly along the inward normal (-nx, -ny) across the bevel
      data[i] = Math.round(128 - nx * mag * 127)
      data[i + 1] = Math.round(128 - ny * mag * 127)
      data[i + 2] = 128
      data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  const url = c.toDataURL('image/png')
  cachePut(bendCache, key, url)
  return url
}

type View = { scrollX: number; scrollY: number; zoom: number }

/**
 * Takes the board's view once per canvas frame and calls set(true) while it pans or zooms: from the second move within
 * GESTURE_IDLE_MS (so a single jump, such as a zoom button, a reset or a board switch, never flickers) until the view has
 * held still that long.
 */
export function gestureWatcher(set: (on: boolean) => void) {
  let last: View | null = null
  let movedAt = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let on = false
  const end = () => {
    clearTimeout(timer)
    if (on) set((on = false))
  }
  return {
    view({ scrollX, scrollY, zoom }: View, now = performance.now()) {
      const moved = !!last && (last.scrollX !== scrollX || last.scrollY !== scrollY || last.zoom !== zoom)
      last = { scrollX, scrollY, zoom }
      if (!moved) return
      const again = now - movedAt < GESTURE_IDLE_MS
      movedAt = now
      if (!on && !again) return
      if (!on) set((on = true))
      clearTimeout(timer)
      timer = setTimeout(end, GESTURE_IDLE_MS)
    },
    stop: end,
  }
}

/** True when a DOM change can add or drop a glass surface; the board's per-frame changes (card leaders, labels) cannot. */
export function touchesGlass(records: Iterable<Pick<MutationRecord, 'addedNodes' | 'removedNodes'>>, tracked: { keys(): Iterable<Node> }): boolean {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n.nodeType === 1 && ((n as Element).matches(ALL_SEL) || (n as Element).querySelector(ALL_SEL))) return true
    }
    // a removed node has lost its ancestors, so a descendant selector no longer matches it: ask the tracked set
    for (const n of r.removedNodes) {
      for (const el of tracked.keys()) if (n.contains(el)) return true
    }
  }
  return false
}

type Tracked = {
  kind: 'control' | 'panel'
  key: string
  rimKey: string
  filterId: string | null
  filterEl: SVGFilterElement | null
}

export function startGlass(): () => void {
  const tracked = new Map<HTMLElement, Tracked>()
  let defs: SVGDefsElement | null = null
  let svgHost: SVGSVGElement | null = null
  let nextId = 0
  let raf = 0

  const mqTransparency = matchMedia('(prefers-reduced-transparency: reduce)')
  const mqContrast = matchMedia('(prefers-contrast: more)')
  const mqDark = matchMedia('(prefers-color-scheme: dark)')
  const isDarkTheme = () => {
    const theme = document.documentElement.dataset.theme
    return theme === 'dark' || (theme !== 'light' && mqDark.matches)
  }
  const isReduced = () => mqTransparency.matches || mqContrast.matches

  const ensureDefs = (): SVGDefsElement => {
    if (defs) return defs
    svgHost = document.createElementNS(SVG_NS, 'svg')
    svgHost.setAttribute('aria-hidden', 'true')
    svgHost.setAttribute('width', '0')
    svgHost.setAttribute('height', '0')
    svgHost.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;overflow:hidden'
    defs = document.createElementNS(SVG_NS, 'defs')
    svgHost.appendChild(defs)
    document.body.appendChild(svgHost)
    return defs
  }

  const dropFilter = (t: Tracked) => {
    if (t.filterEl) {
      t.filterEl.remove()
      t.filterEl = null
      t.filterId = null
    }
  }

  const updateOne = (el: HTMLElement, t: Tracked, dark: boolean, reduced: boolean) => {
    if (reduced) {
      if (t.key !== 'reduced') {
        t.key = 'reduced'
        t.rimKey = ''
        el.style.removeProperty('--lg-rim')
        el.style.removeProperty('--lg-rim-s')
        el.style.removeProperty('--lg-ctl-filter')
        el.dataset.glassBend = 'off'
        dropFilter(t)
      }
      return
    }
    const w = Math.round(el.offsetWidth)
    const h = Math.round(el.offsetHeight)
    if (w < 2 || h < 2) return
    const r = Math.min(Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0), Math.floor(Math.min(w, h) / 2))
    const bend = t.kind === 'control' && canBendControl(w, h)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const rimKey = `${r}x${dark ? 1 : 0}x${dpr}`
    if (t.rimKey !== rimKey) {
      t.rimKey = rimKey
      const rim = makeRim(r, dark, dpr)
      if (rim) {
        el.style.setProperty('--lg-rim', rim)
        el.style.setProperty('--lg-rim-s', rimSlice(r, dpr) / dpr + 'px')
      }
    }
    const key = `${w}x${h}x${r}x${bend ? 1 : 0}`
    if (t.key === key) return
    t.key = key

    if (bend) {
      const mapUrl = makeBendUrl(w, h, r)
      if (mapUrl) {
        if (!t.filterEl) {
          t.filterId = 'fd-glass-bend-' + (++nextId)
          const f = document.createElementNS(SVG_NS, 'filter')
          f.id = t.filterId
          f.setAttribute('x', '0')
          f.setAttribute('y', '0')
          f.setAttribute('width', '100%')
          f.setAttribute('height', '100%')
          f.setAttribute('color-interpolation-filters', 'sRGB')
          const img = document.createElementNS(SVG_NS, 'feImage')
          img.setAttribute('x', '0')
          img.setAttribute('y', '0')
          img.setAttribute('width', '100%')
          img.setAttribute('height', '100%')
          img.setAttribute('preserveAspectRatio', 'none')
          img.setAttribute('result', 'm')
          const disp = document.createElementNS(SVG_NS, 'feDisplacementMap')
          disp.setAttribute('in', 'SourceGraphic')
          disp.setAttribute('in2', 'm')
          disp.setAttribute('xChannelSelector', 'R')
          disp.setAttribute('yChannelSelector', 'G')
          f.append(img, disp)
          ensureDefs().appendChild(f)
          t.filterEl = f
        }
        const scale = Math.min(bevelWidth(w, h) * (BEND_STRENGTH * 0.45), 8)
        t.filterEl.firstElementChild!.setAttribute('href', mapUrl)
        t.filterEl.lastElementChild!.setAttribute('scale', scale.toFixed(2))
        el.style.setProperty('--lg-ctl-filter', `blur(6px) url(#${t.filterId}) saturate(1.3)`)
        el.dataset.glassBend = 'on'
      }
    } else {
      dropFilter(t)
      if (t.kind === 'control') el.style.removeProperty('--lg-ctl-filter')
      el.dataset.glassBend = 'off'
    }
  }

  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const el = entry.target as HTMLElement
      if (tracked.has(el)) schedule()
    }
  })

  const sync = () => {
    raf = 0
    const found = new Set<HTMLElement>()
    for (const el of document.querySelectorAll<HTMLElement>(ALL_SEL)) {
      found.add(el)
      if (!tracked.has(el)) {
        const kind = el.matches(CONTROL_SEL) ? 'control' : 'panel'
        el.dataset.glass = kind
        tracked.set(el, { kind, key: '', rimKey: '', filterId: null, filterEl: null })
        ro.observe(el)
      }
    }
    for (const [el, t] of tracked) {
      if (!found.has(el)) {
        ro.unobserve(el)
        dropFilter(t)
        tracked.delete(el)
      }
    }
    const dark = isDarkTheme()
    const reduced = isReduced()
    for (const [el, t] of tracked) updateOne(el, t, dark, reduced)
  }

  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(sync)
  }

  const domMo = new MutationObserver((records) => {
    if (touchesGlass(records, tracked)) schedule()
  })
  const root = document.getElementById('root') ?? document.body
  domMo.observe(root, { childList: true, subtree: true })

  const themeMo = new MutationObserver(schedule)
  themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  mqTransparency.addEventListener('change', schedule)
  mqContrast.addEventListener('change', schedule)
  mqDark.addEventListener('change', schedule)

  // App.tsx sends the view on every canvas frame
  const gesture = gestureWatcher((on) => document.documentElement.toggleAttribute('data-gesture', on))
  const onView = (e: Event) => gesture.view((e as CustomEvent<View>).detail)
  addEventListener('friday:view', onView)

  sync()

  return () => {
    if (raf) cancelAnimationFrame(raf)
    domMo.disconnect()
    themeMo.disconnect()
    ro.disconnect()
    mqTransparency.removeEventListener('change', schedule)
    mqContrast.removeEventListener('change', schedule)
    mqDark.removeEventListener('change', schedule)
    removeEventListener('friday:view', onView)
    gesture.stop()
    for (const [el, t] of tracked) {
      dropFilter(t)
      el.style.removeProperty('--lg-rim')
      el.style.removeProperty('--lg-rim-s')
      el.style.removeProperty('--lg-ctl-filter')
      delete el.dataset.glass
      delete el.dataset.glassBend
    }
    tracked.clear()
    svgHost?.remove()
  }
}

if (typeof document !== 'undefined' && document.body) startGlass()
