import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The boards sidebar opens and collapses with transform + opacity CSS transitions only (sidebar.css): no JS spring,
// no width or `left` animation, no per-frame variable writes. These read the sources, as glass.test.ts does.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const sidebarCss = read('../src/renderer/styles/sidebar.css')
const appCss = read('../src/renderer/styles/app.css')
const tokens = read('../src/renderer/styles/tokens.css')
const app = read('../src/renderer/App.tsx')
const usePeek = read('../src/renderer/ui/peek.ts')
const rule = (css: string, selector: string) => {
  const i = css.indexOf(selector + ' {')
  expect(i, selector).toBeGreaterThanOrEqual(0)
  return css.slice(i, css.indexOf('}', i))
}

describe('sidebar motion', () => {
  it('has the drawer easing token', () => {
    expect(tokens).toContain('--fd-ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);')
  })

  it('drives no spring or per-frame writes from App.tsx', () => {
    expect(app).not.toMatch(/moveSidebar|sbX|setSbX/)
    // --sb-w is the real width, set from state; the 'sb' event goes out once per change of the sidebar, in a layout effect
    expect(app).toContain("'--sb-w': sidebar.w + 'px'")
    expect(app).toMatch(/useLayoutEffect\(\(\) => \{ dispatchEvent\(new Event\('sb'\)\) \}, \[sidebar\.open, sidebar\.w\]\)/)
    expect(app).not.toMatch(/requestAnimationFrame[^\n]*sb/)
  })

  it('slides .sidebar with transform and opacity, and never animates its width', () => {
    const sb = rule(sidebarCss, '.sidebar')
    expect(sb).toContain('width: var(--sb-w, 260px)')
    const t = rule(sidebarCss, '.app .sidebar')
    expect(t).toContain('transform 220ms var(--fd-ease-drawer)')
    expect(t).toContain('opacity 180ms var(--fd-ease-out)')
    expect(t).not.toMatch(/\b(width|left|margin|all)\b/)
    expect(sidebarCss).toMatch(/\[data-sidebar="collapsed"\] \.sidebar:not\(\[data-peek\]\),[^{]*\{ transform: translateX\(calc\(-100% - var\(--fd-space-2\)\)\); opacity: 0; \}/)
    expect(sidebarCss).toContain('[data-resizing] .app .sidebar { transition: none; }')
  })

  it('outranks the glass panel transition, which would drop the transform once glass.css loads', () => {
    // glass.css's `.sidebar` is one class; `.app .sidebar` is two, so it wins whatever order the sheets load in
    const glass = read('../src/renderer/ui/glass.css')
    expect(glass).toMatch(/\.sidebar,\n\.acard \{[^}]*transition: background-color/)
    expect(glass).not.toMatch(/\.app \.sidebar/)
  })

  it('has no peek keyframes, and usePeek needs no animationend', () => {
    expect(sidebarCss).not.toMatch(/@keyframes peek-|animation: peek-/)
    expect(usePeek).not.toContain('animationend')
  })

  it('sets --sb-clear in CSS on .stage, 0 collapsed or narrow', () => {
    expect(sidebarCss).toContain('[data-sidebar="open"] .stage { --sb-clear: calc(var(--sb-w, 0px) + var(--fd-space-2)); }')
    expect(sidebarCss).toMatch(/@media \(max-width: 860px\) \{\s*\[data-sidebar="open"\] \.stage \{ --sb-clear: 0px; \}/)
    expect(rule(sidebarCss, '.stage')).toContain('--sb-clear: 0px')
  })

  it('shifts the left overlays with a transform and does not animate left', () => {
    for (const sel of ['.bottom-left', '.properties']) {
      const r = rule(appCss, sel)
      expect(r, sel).toContain('left: var(--fd-space-3)')
      expect(r, sel).toContain('transform: translateX(var(--sb-clear, 0px))')
      expect(r, sel).not.toContain('--sb-clear, 0px) + ')
    }
    expect(rule(appCss, '.bottom-left')).toContain('transition: transform 220ms var(--fd-ease-drawer)')
    expect(appCss).toContain('.stage .panel.properties {\n  transition: transform 220ms var(--fd-ease-drawer)')
    const doc = rule(appCss, '.doc-name')
    expect(doc).toContain('left: var(--doc-left)')
    expect(doc).toContain('transition: transform 220ms var(--fd-ease-drawer)')
    expect(appCss).toContain('[data-sidebar="open"] .doc-name { --doc-at: calc(var(--sb-clear, 0px) + var(--fd-space-4)); transform: translateX(calc(var(--doc-at) - var(--doc-left))); }')
    expect(appCss).toContain('[data-resizing] .bottom-left, [data-resizing] .doc-name, [data-resizing] .stage .panel.properties { transition: none; }')
  })

  it('under reduced motion the sidebar only fades and the overlays step aside at once', () => {
    const reduce = sidebarCss.slice(sidebarCss.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduce).toContain('.app .sidebar { transition: opacity 150ms var(--fd-ease-out); }')
    expect(reduce).toMatch(/\[data-sidebar="collapsed"\] \.sidebar\[data-peek="closing"\] \{ transform: none; \}/)
    expect(appCss).toContain('.bottom-left, .doc-name, .stage .panel.properties { transition: none; }')
  })
})
