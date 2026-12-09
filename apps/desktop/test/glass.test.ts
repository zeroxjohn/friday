import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BEND_MAX_DEPTH,
  CONTROL_BEND_ENABLED,
  GESTURE_IDLE_MS,
  RIM_WIDTH,
  SHINE_DARK,
  SHINE_LIGHT,
  VAST_AREA,
  bendProfile,
  bevelWidth,
  canBendControl,
  gestureWatcher,
  isChromium,
  rimAlpha,
  rimSlice,
  rimSquare,
  rimTiles,
  roundedRectSdf,
  touchesGlass,
} from '../src/renderer/ui/glass'

const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136.0.0.0 Electron/36.0.0 Safari/537.36'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'
const FIREFOX_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0'

describe('glass optics and gates', () => {
  it('detects Chromium user agents only', () => {
    expect(isChromium(CHROME_UA)).toBe(true)
    expect(isChromium(SAFARI_UA)).toBe(false)
    expect(isChromium(FIREFOX_UA)).toBe(false)
  })

  it('enforces VAST 80,000 px² limit and Chromium requirement for control bend', () => {
    expect(VAST_AREA).toBe(80_000)
    expect(canBendControl(584, 52, CHROME_UA)).toBe(CONTROL_BEND_ENABLED)
    expect(canBendControl(130, 38, CHROME_UA)).toBe(CONTROL_BEND_ENABLED)
    expect(canBendControl(72, 38, CHROME_UA)).toBe(CONTROL_BEND_ENABLED)
    expect(canBendControl(36, 36, CHROME_UA)).toBe(CONTROL_BEND_ENABLED) // the minimap button
    expect(canBendControl(208, 144, CHROME_UA)).toBe(CONTROL_BEND_ENABLED) // the minimap panel is under VAST, but never takes the bend: it is a panel
    expect(canBendControl(220, 400, CHROME_UA)).toBe(false)
    expect(canBendControl(584, 52, SAFARI_UA)).toBe(false)
    expect(canBendControl(584, 52, FIREFOX_UA)).toBe(false)
  })

  it('matches reference.md bevel widths', () => {
    expect(bevelWidth(584, 52)).toBeCloseTo(15.6, 5)
    expect(bevelWidth(130, 38)).toBeCloseTo(11.4, 5)
    expect(bevelWidth(400, 400)).toBe(BEND_MAX_DEPTH)
  })

  it('computes rounded rect SDF and directional specular rim', () => {
    const [dTop, nxTop, nyTop] = roundedRectSdf(50, 0, 50, 20, 10)
    expect(dTop).toBeCloseTo(0, 5)
    expect(nxTop).toBe(0)
    expect(nyTop).toBe(-1)

    // top-left brightest, top-right and bottom-left dark, gone past 0.65px
    expect(RIM_WIDTH).toBe(0.65)
    expect(SHINE_LIGHT).toBe(0.22)
    expect(SHINE_DARK).toBe(0.1)
    const tl = rimAlpha(0, -Math.SQRT1_2, -Math.SQRT1_2, SHINE_LIGHT)
    const tr = rimAlpha(0, Math.SQRT1_2, -Math.SQRT1_2, SHINE_LIGHT)
    const bl = rimAlpha(0, -Math.SQRT1_2, Math.SQRT1_2, SHINE_LIGHT)
    const darkTl = rimAlpha(0, -Math.SQRT1_2, -Math.SQRT1_2, SHINE_DARK)
    expect(tl).toBeCloseTo(SHINE_LIGHT, 5)
    expect(darkTl).toBeCloseTo(SHINE_DARK, 5)
    expect(tr).toBe(0)
    expect(bl).toBe(0)
    expect(rimAlpha(RIM_WIDTH, -Math.SQRT1_2, -Math.SQRT1_2, SHINE_LIGHT)).toBe(0)
    expect(rimAlpha(RIM_WIDTH / 2, -Math.SQRT1_2, -Math.SQRT1_2, SHINE_LIGHT)).toBeGreaterThan(0)
  })

  it('tapers bend profile smoothly from 1 at edge to 0 at bevel', () => {
    expect(bendProfile(0, 15.6)).toBe(1)
    expect(bendProfile(7.8, 15.6)).toBeCloseTo(0.25, 5)
    expect(bendProfile(15.6, 15.6)).toBe(0)
    expect(bendProfile(20, 15.6)).toBe(0)
  })
})

describe('9-slice rim', () => {
  // the rim as it was drawn before: one image at the surface's own size
  const full = (w: number, h: number, r: number, dpr: number, shine: number) => {
    const out: number[] = []
    for (let py = 0; py < h * dpr; py++) {
      for (let px = 0; px < w * dpr; px++) {
        const [d, nx, ny] = roundedRectSdf((px + 0.5) / dpr, (py + 0.5) / dpr, w / 2, h / 2, Math.min(r, w / 2, h / 2))
        out.push(Math.round(rimAlpha(d, nx, ny, shine) * 255))
      }
    }
    return out
  }
  // the tiles laid out as glass.css places them: corners at the corners, edges stretched between them
  const sliced = (w: number, h: number, r: number, dpr: number, shine: number) => {
    const n = rimSlice(r, dpr), size = 2 * n + 1, square = rimSquare(r, dpr, shine), pw = w * dpr, ph = h * dpr
    const at = (p: number, len: number) => (p < n ? p : p >= len - n ? p - len + size : n)
    return Array.from({ length: pw * ph }, (_, i) => square[at(Math.floor(i / pw), ph) * size + at(i % pw, pw)])
  }

  it('matches a rim drawn at the full size, pixel for pixel', () => {
    for (const [w, h, r] of [[300, 180, 20], [584, 52, 20], [130, 38, 19], [220, 401, 20], [40, 40, 20], [90, 30, 0]]) {
      for (const dpr of [1, 2]) {
        for (const shine of [SHINE_LIGHT, SHINE_DARK]) {
          expect(sliced(w, h, r, dpr, shine), `${w}x${h} r${r} @${dpr}x`).toEqual(full(w, h, r, dpr, shine))
        }
      }
    }
  })

  it('cuts four corners and four 1px edges, and nothing from the centre', () => {
    expect(rimTiles(4)).toEqual([
      [0, 0, 4, 4], [5, 0, 4, 4], [0, 5, 4, 4], [5, 5, 4, 4],
      [4, 0, 1, 4], [4, 5, 1, 4], [0, 4, 4, 1], [5, 4, 4, 1],
    ])
    expect(rimSlice(0, 2)).toBe(1)
    expect(rimSlice(19, 1.5)).toBe(29)
  })
})

describe('pan and zoom gesture', () => {
  afterEach(() => vi.useRealTimers())
  const view = (scrollX: number, zoom = 1) => ({ scrollX, scrollY: 0, zoom })
  const watch = () => {
    vi.useFakeTimers()
    const calls: boolean[] = []
    return { calls, g: gestureWatcher((on) => calls.push(on)) }
  }

  it('starts on a continuing move and ends 120 ms after the last one', () => {
    const { calls, g } = watch()
    expect(GESTURE_IDLE_MS).toBe(120)
    g.view(view(0), 0)
    g.view(view(1), 16)
    expect(calls).toEqual([])
    g.view(view(1, 1.1), 32)
    expect(calls).toEqual([true])
    vi.advanceTimersByTime(100)
    g.view(view(2, 1.1), 132)
    vi.advanceTimersByTime(119)
    expect(calls).toEqual([true])
    vi.advanceTimersByTime(1)
    expect(calls).toEqual([true, false])
  })

  it('ignores single jumps and frames that do not move the view', () => {
    const { calls, g } = watch()
    g.view(view(0), 0)
    g.view(view(50), 16) // a zoom button, a reset, a board switch
    for (let t = 32; t < 400; t += 16) g.view(view(50), t)
    g.view(view(90), 500)
    expect(calls).toEqual([])
  })

  it('clears the mark when it stops', () => {
    const { calls, g } = watch()
    g.view(view(0), 0)
    g.view(view(1), 16)
    g.view(view(2), 32)
    g.stop()
    vi.advanceTimersByTime(500)
    expect(calls).toEqual([true, false])
  })
})

describe('DOM changes that re-measure the glass', () => {
  const node = (isSurface = false, children: object[] = []): any => {
    const self = {
      nodeType: 1,
      matches: () => isSurface,
      querySelector: (): object | null => children.find((c: any) => c.matches() || c.querySelector()) ?? null,
      contains: (n: object): boolean => n === self || children.some((c: any) => c.contains(n)),
    }
    return self
  }
  const text = { nodeType: 3, contains: () => false } as any
  const added = (...n: any[]) => [{ addedNodes: n, removedNodes: [] }] as any
  const removed = (...n: any[]) => [{ addedNodes: [], removedNodes: n }] as any

  it('takes an added surface, or a subtree that holds one', () => {
    expect(touchesGlass(added(node(true)), new Map())).toBe(true)
    expect(touchesGlass(added(node(false, [node(false, [node(true)])])), new Map())).toBe(true)
    expect(touchesGlass(added(text, node(false, [node()])), new Map())).toBe(false)
  })

  it('takes a removed tracked surface, or a subtree that holds one', () => {
    const card = node(true)
    const tracked = new Map([[card, 0]])
    expect(touchesGlass(removed(card), tracked)).toBe(true)
    expect(touchesGlass(removed(text, node(), node(false, [card])), tracked)).toBe(true)
    // the card leaders redraw on every frame of a pan: lines and circles, no surface
    expect(touchesGlass(removed(node(), node()), tracked)).toBe(false)
  })
})

describe('glass.css Gossamer Sheer tokens and fallbacks', () => {
  const css = readFileSync(new URL('../src/renderer/ui/glass.css', import.meta.url), 'utf8')
  const ts = readFileSync(new URL('../src/renderer/ui/glass.ts', import.meta.url), 'utf8')

  it('uses Gossamer Sheer light/dark tints and frost blurs across the 6 approved surfaces', () => {
    expect(css).toContain('--tint-ctl: rgb(255 255 255 / .36)')
    expect(css).toContain('--tint-panel: rgb(255 255 255 / .44)')
    expect(css).toContain('--lg-top-sheen: rgb(255 255 255 / .72)')
    expect(css).toContain('--lg-edge: rgb(0 0 0 / .06)')
    expect(css).toContain('--tint-ctl: rgb(14 14 16 / .56)')
    expect(css).toContain('--tint-panel: rgb(14 14 16 / .62)')
    expect(css).toContain('--lg-top-sheen: rgb(255 255 255 / .11)')
    expect(css).toContain('--lg-edge: rgb(255 255 255 / .07)')
    expect(css).toContain('--glass-icon: #4A4A47')
    expect(css).toContain('--glass-icon: #B9B9B5')
    expect(css).toContain('blur(6px) saturate(1.3)')
    expect(css).toContain('blur(12px) saturate(1.3)')
    expect(ts).toContain('blur(6px) url(#${t.filterId}) saturate(1.3)')
    expect(css).toContain('.toolbar-wrap .fd-mt-bar')
    expect(css).toContain('.bottom-left .pill-group')
    expect(css).toContain('.panel.properties')
    expect(css).toContain('.panel.agent-card')
    expect(css).toContain('.sidebar')
    expect(css).toContain('.acard')
    expect(ts).toMatch(/PANEL_SEL\s*=\s*'[^']*\.sidebar/)
    expect(ts).toMatch(/PANEL_SEL\s*=\s*'[^']*\.acard/)
    expect(ts).not.toMatch(/CONTROL_SEL\s*=\s*'[^']*\.sidebar/)
    expect(ts).not.toMatch(/CONTROL_SEL\s*=\s*'[^']*\.acard/)
  })

  it('puts the open minimap in the panel selectors and its button in the control selectors', () => {
    expect(ts).toMatch(/PANEL_SEL\s*=\s*'[^']*\.minimap\.panel/)
    expect(ts).toMatch(/CONTROL_SEL\s*=\s*'[^']*\.minimap-open/)
    expect(ts).not.toMatch(/CONTROL_SEL\s*=\s*'[^']*\.minimap\.panel/)
    expect(ts).not.toMatch(/PANEL_SEL\s*=\s*'[^']*\.minimap-open/)
  })

  describe('minimap', () => {
    // the glass rules of the minimap are the block from the minimap comment on
    const block = css.slice(css.indexOf('/* ---------- Minimap:'))
    const rule = (selector: string) => block.match(new RegExp('(?:^|\\n)' + selector.replace(/[.[\]()]/g, '\\$&') + ' \\{([^}]*)\\}'))?.[1] ?? ''

    it('gives the open map panel glass and its button control glass, never the other way round', () => {
      expect(rule('.minimap.panel')).toContain('background-color: var(--tint-panel)')
      expect(rule('.minimap.panel')).toContain('backdrop-filter: blur(12px) saturate(1.3)')
      expect(rule('.minimap-open')).toContain('background-color: var(--tint-ctl)')
      expect(rule('.minimap-open')).toContain('backdrop-filter: var(--lg-ctl-filter, blur(6px) saturate(1.3))')
      expect(rule('.minimap.panel')).not.toContain('--lg-ctl-filter')
    })

    it('draws the rim on the map, the button and the button while it is hovered', () => {
      expect(block).toMatch(/\.minimap\.panel,\n\.minimap-open,\n\.minimap-open\.chip-btn:hover:not\(:disabled\) \{\s*--lg-rim-mid[^}]*background-image: var\(--lg-rim, none\)/)
    })

    it('keeps the open and close transitions of app.css next to the glass ones', () => {
      for (const sel of ['.minimap.panel', '.minimap-open']) {
        const t = rule(sel).match(/transition:([^;]*);/)?.[1] ?? ''
        expect(t, sel).toContain('opacity var(--fd-duration-base)')
        expect(t, sel).toContain('transform var(--fd-duration-base)')
        expect(t, sel).toContain('background-color var(--fd-duration-fast)')
        expect(t, sel).toContain('box-shadow var(--fd-duration-fast)')
      }
      expect(rule('.minimap-open')).toContain('color var(--fd-duration-fast)')
      // closing stays quicker than opening, for every property of the list
      expect(block).toMatch(/\.minimap\.panel:not\(\[data-open\]\),\n\.minimap-open:not\(\[data-open\]\) \{ transition-duration: var\(--fd-duration-fast\); \}/)
    })

    it('styles the collapse button as a veil on the glass', () => {
      expect(rule('.minimap.panel .minimap-collapse')).toContain('background: var(--lg-within)')
      expect(block).toContain('.minimap.panel .minimap-collapse:hover { background: var(--lg-within-active)')
      expect(block).toContain('.minimap-open.chip-btn:hover:not(:disabled) { background-color: var(--lg-within-active)')
    })

    it('goes solid under reduce transparency and increase contrast, and instant for tint and shadow under reduced motion', () => {
      const solid = block.slice(block.indexOf('@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)'), block.indexOf('@media (prefers-reduced-motion: reduce)'))
      expect(solid).toMatch(/\.minimap\.panel,\s*\.minimap-open \{[^}]*background-color: var\(--fd-surface\);[^}]*background-image: none;[^}]*backdrop-filter: none;[^}]*box-shadow: var\(--fd-shadow-1\)/)
      expect(solid).toContain('.minimap.panel .minimap-collapse { background: var(--fd-surface)')
      expect(solid).toContain('.minimap-open.chip-btn:hover:not(:disabled) { background-color: color-mix(')
      const motion = block.slice(block.indexOf('@media (prefers-reduced-motion: reduce)'))
      expect(motion).toContain('.minimap.panel { transition-duration: var(--fd-duration-base), var(--fd-duration-base), 0ms, 0ms; }')
      expect(motion).toContain('.minimap-open { transition-duration: var(--fd-duration-base), var(--fd-duration-base), 0ms, var(--fd-duration-fast), 0ms; }')
    })

    it('does not pause the minimap blur for a gesture', () => {
      expect(block).not.toContain('data-gesture')
    })
  })

  it('pauses the blur on answer cards only, and never over the solid accessibility chrome', () => {
    const pause = css.indexOf(':where(:root[data-gesture]) .acard {')
    expect(pause).toBeGreaterThan(0)
    expect(pause).toBeLessThan(css.indexOf('@media (prefers-reduced-transparency: reduce)'))
    expect(css.match(/\[data-gesture\][^{]*\{/g)).toEqual(['[data-gesture]) .acard {'])
    expect(css).toMatch(/\.acard \{\s*will-change: backdrop-filter;\s*transition: box-shadow [^,;]*;\s*\}/)
  })

  it('sets Crisp Ink type on the glass panels, and gives the solid fallbacks their token colours back', () => {
    expect(css).toContain('font-optical-sizing: auto')
    expect(css).toContain('[data-theme="dark"] :is(.panel.properties, .panel.agent-card, .sidebar, .acard) { -webkit-font-smoothing: antialiased; }')
    expect(css).toContain('.acard .an-hl { font-weight: 520; letter-spacing: -0.01em; }')
    expect(css).toContain('.panel.agent-card .ac-agent-title { font-weight: 480; letter-spacing: 0; }')
    expect(css).toMatch(/\.acard \.an-a,\n\.acard \.an-md \{\s*font-weight: 440; letter-spacing: 0;\s*color: color-mix\(in srgb, var\(--fd-ink\) var\(--glass-body-ink\), var\(--fd-ink-2\)\);/)
    expect(css).toContain('color: color-mix(in srgb, var(--fd-muted), var(--fd-ink) var(--glass-muted-ink));')
    expect(css).toContain('--glass-body-ink: 86%')
    expect(css).toContain('--glass-body-ink: 88%')
    expect(css).toContain('--glass-muted-ink: 56%')
    expect(css).toContain('--glass-muted-ink: 55%')
    const solid = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce)'))
    expect(solid).toMatch(/\.acard \.an-a,\s*\.acard \.an-md \{ color: var\(--fd-ink-2\); \}/)
    expect(solid).toContain('.acard .an-prompt { background: var(--fd-fill-1); }')
    expect(solid).toMatch(/\.acard \.an-item \+ \.an-item,\s*\.acard \.an-row \{ box-shadow: inset 0 1px 0 var\(--fd-line\); \}/)
  })

  it("tints the answer card's prompt pill, with no line under it, and draws its hairlines with the glass edge", () => {
    expect(css).toContain('.acard .an-prompt { background: var(--lg-within); }')
    expect(css).toMatch(/\.acard \.an-item \+ \.an-item,\s*\.acard \.an-row \{ box-shadow: inset 0 1px 0 var\(--lg-edge\); \}/)
  })

  it('reuses its media query lists', () => {
    expect(ts.match(/matchMedia\(/g)).toHaveLength(3)
  })

  it('keeps active tool opaque, swatch solid-backed, and excludes forbidden surfaces', () => {
    expect(css).toContain('.toolbar-wrap .fd-mt-tool[aria-pressed="true"] { background: var(--fd-blue); color: var(--fd-on-blue); }')
    expect(css).toContain('.panel.properties .swatch { background: var(--fd-surface); }')
    expect(css).not.toMatch(/\.dialog\b|\.menu\b|\.toast\b/)
  })

  it('includes reduced-transparency, increased-contrast, and reduced-motion fallbacks including .sidebar and .acard', () => {
    expect(css).toContain('@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)')
    expect(css).toContain('backdrop-filter: none')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain('transition-duration: 0ms')
    const reducedTransparency = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce)'))
    expect(reducedTransparency).toContain('.sidebar')
    expect(reducedTransparency).toContain('.acard')
    const reducedMotion = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reducedMotion).toContain('.sidebar')
    expect(reducedMotion).toContain('.acard')
  })
})
