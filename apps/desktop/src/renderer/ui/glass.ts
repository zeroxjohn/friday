// Internal Liquid Glass runtime (Gossamer Sheer): paints the 0.65px specular rim PNG on all 6 approved chrome surfaces
// and attaches Chromium's subtle SVG feDisplacementMap backdrop bend to the 3 control surfaces (toolbar + 2 pills) when under VAST (80,000 px²).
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

const CONTROL_SEL = '.toolbar-wrap .fd-mt-bar, .bottom-left .pill-group'
const PANEL_SEL = '.panel.properties, .panel.agent-card, .sidebar, .acard'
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

const rimCache = new Map<string, string>()
const bendCache = new Map<string, string>()

function cachePut(map: Map<string, string>, key: string, value: string) {
  if (map.size >= 32) map.delete(map.keys().next().value!)
  map.set(key, value)
}

function makeRimUrl(w: number, h: number, r: number, dark: boolean): string {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const key = `${w}x${h}x${r}x${dark ? 1 : 0}x${dpr}`
  const hit = rimCache.get(key)
  if (hit) return hit
  const pw = Math.max(1, Math.round(w * dpr))
  const ph = Math.max(1, Math.round(h * dpr))
  const pair = makeCanvas(pw, ph)
  if (!pair) return ''
  const [c, ctx] = pair
  const img = ctx.createImageData(pw, ph)
  const data = img.data
  const hw = w / 2, hh = h / 2, rad = Math.min(r, hw, hh)
  const shine = dark ? SHINE_DARK : SHINE_LIGHT
  const pad = Math.ceil((rad + 2) * dpr)
  const edge = Math.ceil(3 * dpr)
  for (let py = 0; py < ph; py++) {
    const y = (py + 0.5) / dpr
    const topOrBot = py < pad || py >= ph - pad
    const xEnd = topOrBot ? pw : edge
    for (let px = 0; px < pw; px++) {
      if (!topOrBot && px === xEnd) px = Math.max(px, pw - edge)
      if (px >= pw) break
      const x = (px + 0.5) / dpr
      const [d, nx, ny] = roundedRectSdf(x, y, hw, hh, rad)
      const a = rimAlpha(d, nx, ny, shine)
      if (a <= 0) continue
      const i = (py * pw + px) * 4
      data[i] = 255
      data[i + 1] = 255
      data[i + 2] = 255
      data[i + 3] = Math.round(a * 255)
    }
  }
  ctx.putImageData(img, 0, 0)
  const url = `url("${c.toDataURL('image/png')}")`
  cachePut(rimCache, key, url)
  return url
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

type Tracked = {
  kind: 'control' | 'panel'
  key: string
  filterId: string | null
  filterEl: SVGFilterElement | null
}

function isDarkTheme(): boolean {
  const theme = document.documentElement.dataset.theme
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return matchMedia('(prefers-color-scheme: dark)').matches
}

function isReduced(): boolean {
  return matchMedia('(prefers-reduced-transparency: reduce)').matches || matchMedia('(prefers-contrast: more)').matches
}

export function startGlass(): () => void {
  const tracked = new Map<HTMLElement, Tracked>()
  let defs: SVGDefsElement | null = null
  let svgHost: SVGSVGElement | null = null
  let nextId = 0
  let raf = 0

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
        el.style.removeProperty('--lg-rim')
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
    const key = `${w}x${h}x${r}x${dark ? 1 : 0}x${bend ? 1 : 0}`
    if (t.key === key) return
    t.key = key

    const rim = makeRimUrl(w, h, r, dark)
    if (rim) el.style.setProperty('--lg-rim', rim)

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
        tracked.set(el, { kind, key: '', filterId: null, filterEl: null })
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
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType === 1) { schedule(); return }
      }
      for (const n of r.removedNodes) {
        if (n.nodeType === 1) { schedule(); return }
      }
    }
  })
  const root = document.getElementById('root') ?? document.body
  domMo.observe(root, { childList: true, subtree: true })

  const themeMo = new MutationObserver(schedule)
  themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  const mqTransparency = matchMedia('(prefers-reduced-transparency: reduce)')
  const mqContrast = matchMedia('(prefers-contrast: more)')
  const mqDark = matchMedia('(prefers-color-scheme: dark)')
  mqTransparency.addEventListener('change', schedule)
  mqContrast.addEventListener('change', schedule)
  mqDark.addEventListener('change', schedule)

  sync()

  return () => {
    if (raf) cancelAnimationFrame(raf)
    domMo.disconnect()
    themeMo.disconnect()
    ro.disconnect()
    mqTransparency.removeEventListener('change', schedule)
    mqContrast.removeEventListener('change', schedule)
    mqDark.removeEventListener('change', schedule)
    for (const [el, t] of tracked) {
      dropFilter(t)
      el.style.removeProperty('--lg-rim')
      el.style.removeProperty('--lg-ctl-filter')
      delete el.dataset.glass
      delete el.dataset.glassBend
    }
    tracked.clear()
    svgHost?.remove()
  }
}

if (typeof document !== 'undefined' && document.body) startGlass()
