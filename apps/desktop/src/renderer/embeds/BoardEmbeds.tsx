// The board's live elements: each graph and matrix, and each text with maths in it, as a DOM view over the canvas, in a layer between the drawing and the selection
// overlay, so the board's selection outline, handles, move and resize work on it as on any shape. The layer takes no
// pointer events until a graph is focused (double-click or ↩): then that graph alone takes the pointer and the keys
// (its pan, zoom, sliders and points) until Esc or a press outside it.
//
// Places are written on every frame the canvas draws, never by React, so a pan never waits for a render. Each view is
// rendered at its real size on screen (rz, its render zoom); while the board zooms, the views are CSS-scaled from the
// last render and drawn again at the new zoom once it settles (SETTLE_MS), as map tiles are: the views on screen first,
// a few a frame, and the others when they come into view.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { GraphState } from '../../shared/graphSpec'
import type { Editor } from '../canvas/editor'
import { wheelInScroller } from '../canvas/innerScroll'
import { isEmbed, type GraphElement, type MatrixElement, type NotebookElement, type NotebookOutputElement, type TextElement, type WebElement } from '../canvas/types'
import { NotebookEmbed } from '../notebook/card/NotebookEmbed'
import { NotebookOutputEmbed } from '../notebook/output/NotebookOutputEmbed'
import { noteBoardMove, WebView, type PressFn, type ZoomFn } from './WebView'
import { isMathText } from './load'
import { cover, uncover } from './covered'
import { TextMathView } from './TextMathView'
import { toLocal } from '../canvas/geometry'
import { GraphView } from './GraphView'
import { MatrixView, cellAt, checkedMatrix } from './MatrixView'
import '../styles/embeds.css'

const SETTLE_MS = 140
/** The views drawn again at a settled zoom in one frame. */
const PER_FRAME = 3

/** One style property, written only when it changes. */
const set = (node: HTMLElement, key: 'opacity' | 'width' | 'height' | 'transformOrigin' | 'visibility', value: string) => {
  if (node.style[key] !== value) node.style[key] = value
}
/** A web page is shown as its last snapshot while the board moves faster than this (screen px per frame), and until it has been still for STILL_MS. */
const FAST_PX = 24
const STILL_MS = 220
/** ... and while it is narrower than this on screen, too small to use; it is live again only past LIVE_AGAIN_PX, so a zoom that hovers at the line does not flip it. */
const MIN_LIVE_PX = 240
const LIVE_AGAIN_PX = 280

export function BoardEmbeds({ editor }: { editor: Editor }) {
  const ui = useSyncExternalStore(editor.subscribe, editor.getUI)
  const [version, setVersion] = useState(editor.scene.version)
  // the zoom the board last settled at, and the zoom each view is drawn at (on its node as data-rz once rendered)
  const settled = useRef(editor.viewport.zoom)
  const zoomsDrawn = useRef(new Map<string, number>())
  const [drawn, redraw] = useReducer((n: number) => n + 1, 0)
  const redrawFrame = useRef(0)
  const zoomOf = (id: string) => {
    let rz = zoomsDrawn.current.get(id)
    if (rz === undefined) zoomsDrawn.current.set(id, (rz = settled.current))
    return rz
  }
  // a notebook is a DOM view at every zoom, as a graph is, so zooming never swaps it for a differently laid out picture;
  // the card itself turns its editors into static text below a readable zoom (NotebookEmbed)
  const embeds = useMemo(() => editor.scene.elements.filter(isEmbed), [editor, version, ui.sceneVersion])
  const editing = ui.editingText ? editor.editingTextId : null
  const texts = useMemo(() => editor.scene.elements.filter((e) => isMathText(e) && e.id !== editing) as TextElement[], [editor, version, ui.sceneVersion, editing])
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const timer = useRef(0)
  const focused = ui.focusedEmbed
  const layer = useRef<HTMLDivElement>(null)
  const presses = useRef(new Map<string, PressFn>())
  const zooms = useRef(new Map<string, ZoomFn>())
  const motion = useRef({ x: 0, y: 0, z: 0, until: 0, timer: 0 })

  const place = useCallback(() => {
    // a move or a resize changes the scene without a UI update: render the new sizes
    if (editor.scene.version !== version) setVersion(editor.scene.version)
    const z = editor.viewport.zoom
    if (z !== settled.current) {
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => { settled.current = editor.viewport.zoom; place() }, SETTLE_MS)
    }
    const { w: vw, h: vh } = editor.viewSize()
    const stale: string[] = []
    const m = motion.current, now = performance.now()
    const sx0 = editor.viewport.scrollX * z, sy0 = editor.viewport.scrollY * z
    // a pan, not a zoom: a zoom about the pointer moves the origin on screen too, and a live page scales smoothly
    const zoomed = z !== m.z
    m.z = z
    if (!zoomed && Math.hypot(sx0 - m.x, sy0 - m.y) > FAST_PX) {
      m.until = now + STILL_MS
      clearTimeout(m.timer)
      m.timer = window.setTimeout(place, STILL_MS + 10)
    }
    if (zoomed || sx0 !== m.x || sy0 !== m.y) noteBoardMove()
    m.x = sx0
    m.y = sy0
    const moving = now < m.until
    // a will-change layer is drawn as one bitmap at a whole-pixel origin: placed at a fraction of a device pixel, every
    // text in it is resampled soft, so each view lands on a whole device pixel
    const dpr = window.devicePixelRatio
    const px = (v: number) => Math.round(v * dpr) / dpr + 'px'
    for (const [id, node] of nodes.current) {
      const el = editor.scene.get(id)
      if (!el) continue
      const [sx, sy] = editor.worldToScreen(el.x, el.y)
      const w = el.width * z, h = el.height * z
      // a page in fullscreen (a video) fills the board, unscaled; it stays where it is in the page, so it never reloads
      if (node.dataset.fullscreen !== undefined) {
        set(node, 'visibility', '')
        set(node, 'width', vw + 'px')
        set(node, 'height', vh + 'px')
        node.style.transform = 'none'
        continue
      }
      const off = sx > vw || sy > vh || sx + w < 0 || sy + h < 0
      set(node, 'visibility', off ? 'hidden' : '')
      if (!off && zoomsDrawn.current.get(id) !== settled.current) stale.push(id)
      // k scales this view's own last render to the zoom now, whatever the other views were drawn at
      const rz = Number(node.dataset.rz), k = z / rz
      if (el.type === 'web') {
        const was = node.dataset.still !== undefined
        const small = el.width * z < (was ? LIVE_AGAIN_PX : MIN_LIVE_PX)
        const still = el.id !== editor.getUI().focusedEmbed && node.dataset.fullscreen === undefined && (moving || small)
        if (still !== was) node.toggleAttribute('data-still', still)
        // while a live page zooms toward the line, keep its snapshot fresh, so the switch shows the page as it is
        if (zoomed && !still && !off && el.width * z < LIVE_AGAIN_PX * 2) node.dispatchEvent(new Event('web-snap'))
        // a hidden guest is still drawn again at every new scale: while it is hidden (too small on screen, or off screen)
        // its scale is held where it was (--hold undoes the zoom since), so a zoom costs the guest nothing until it is shown
        // again (set on the frame, which holds only the guest: on the card it restyled the whole card at every frame)
        const frame = node.querySelector<HTMLElement>('.web-frame')
        if (still || off) {
          node.dataset.held ??= String(z)
          frame?.style.setProperty('--hold', String(Number(node.dataset.held) / z))
        } else if (node.dataset.held !== undefined) { frame?.style.removeProperty('--hold'); delete node.dataset.held }
      }
      // only the transform changes in a pan or a zoom: the rest is written when it changes, so a frame restyles nothing else
      const rw = el.width * rz, rh = el.height * rz
      set(node, 'opacity', String(el.opacity / 100))
      set(node, 'width', rw + 'px')
      set(node, 'height', rh + 'px')
      set(node, 'transformOrigin', el.angle ? rw / 2 + 'px ' + rh / 2 + 'px' : '0 0')
      node.style.transform = el.angle
        ? 'translate(' + px(sx + w / 2 - rw / 2) + ', ' + px(sy + h / 2 - rh / 2) + ') rotate(' + el.angle + 'rad) scale(' + k + ')'
        : 'translate(' + px(sx) + ', ' + px(sy) + ') scale(' + k + ')'
    }
    // not while the board still zooms: that render would be out of date at once
    if (stale.length && z === settled.current && !redrawFrame.current) redrawFrame.current = requestAnimationFrame(() => {
      redrawFrame.current = 0
      if (editor.viewport.zoom !== settled.current) return
      for (const id of stale.slice(0, PER_FRAME)) zoomsDrawn.current.set(id, settled.current)
      redraw()
    })
  }, [editor, version])
  useEffect(() => editor.onFrame(place), [editor, place])
  // in the commit that renders a view at a new rz, before the browser can paint it: a view drawn at the new zoom but still
  // scaled by the old k showed for a frame at k times its size (a notebook at 1.9x after a pinch from 21% to 40%)
  useLayoutEffect(() => place(), [place, embeds, texts, drawn])
  useEffect(() => () => { clearTimeout(timer.current); clearTimeout(motion.current.timer); cancelAnimationFrame(redrawFrame.current) }, [])

  // web pages: a press on one's body focuses it and replays the press there; one on a header button presses the button
  useEffect(() => {
    editor.onWebPress = (id, cx, cy) => {
      const node = nodes.current.get(id)
      if (!node) return false
      const inside = (r: DOMRect) => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
      const button = [...node.querySelectorAll<HTMLButtonElement>('.web-tools button, .web-zoom[data-shown] button')].find((b) => inside(b.getBoundingClientRect()))
      if (button) { button.click(); return true }
      const body = node.querySelector('.web-body')
      if (!body || !inside(body.getBoundingClientRect())) return false
      editor.focusEmbed(id)
      presses.current.get(id)?.(cx, cy)
      return true
    }
    editor.onWebZoom = (id, step) => zooms.current.get(id)?.(step)
    // Esc in a page's guest never reaches this document: main reports it
    const off = window.fridayDesktop?.web?.onEscape(() => editor.focusEmbed(null))
    return () => { editor.onWebPress = null; editor.onWebZoom = null; off?.() }
  }, [editor])
  // a focused graph is used at its real size at once
  useEffect(() => {
    if (!focused) return
    clearTimeout(timer.current)
    settled.current = editor.viewport.zoom
    zoomsDrawn.current.set(focused, settled.current)
    redraw()
  }, [focused, editor])

  // the matrix cell under the pointer: the canvas keeps every press, so the hover is worked out from the board point
  const [hover, setHover] = useState<{ id: string; cell: [number, number] } | null>(null)
  useEffect(() => {
    const host = layer.current?.parentElement
    if (!host) return
    const move = (e: PointerEvent) => {
      let next: typeof hover = null
      if (!e.buttons) {
        const r = host.getBoundingClientRect()
        const [x, y] = editor.screenToWorld(e.clientX - r.left, e.clientY - r.top)
        const els = editor.scene.elements
        for (let i = els.length - 1; i >= 0 && !next; i--) {
          const el = els[i]
          if (el.type !== 'matrix') continue
          const spec = checkedMatrix(el.spec)
          const [lx, ly] = toLocal(el, x, y)
          const cell = spec.ok && cellAt(spec.spec, el.width, el.height, lx, ly)
          if (cell) next = { id: el.id, cell }
        }
      }
      setHover((h) => (h?.id === next?.id && h?.cell[0] === next?.cell[0] && h?.cell[1] === next?.cell[1] ? h : next))
    }
    const leave = () => setHover(null)
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerleave', leave)
    return () => { host.removeEventListener('pointermove', move); host.removeEventListener('pointerleave', leave) }
  }, [editor])

  const onState = useCallback((id: string, state: GraphState) => editor.setEmbedState(id, state), [editor])
  // the wheel over a focused graph's title or sliders still pans and zooms the board; over its plot it is the graph's
  useEffect(() => {
    const node = layer.current
    if (!node) return
    const wheel = (e: WheelEvent) => { if (!(e.target as Element).closest('.MafsView') && !wheelInScroller(e, node)) editor.wheel(e) }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [editor])

  return (
    <div ref={layer} className="board-embeds" data-focus={focused ? '' : undefined}>
      {embeds.map((el) => (
        <div key={el.id} className="embed" data-embed={el.id} data-rz={zoomOf(el.id)} data-focused={el.id === focused ? '' : undefined}
          ref={(n) => { if (n) { nodes.current.set(el.id, n); cover(el.id) } else { nodes.current.delete(el.id); uncover(el.id) } }}>
          <EmbedBody el={el} rz={zoomOf(el.id)} focused={el.id === focused} editor={editor} presses={presses.current} zooms={zooms.current} onState={onState}
            hover={hover?.id === el.id ? hover.cell : null} />
        </div>
      ))}
      {texts.map((el) => (
        <div key={el.id} className="embed embed-text" data-embed={el.id} data-rz={zoomOf(el.id)}
          ref={(n) => { if (n) nodes.current.set(el.id, n); else nodes.current.delete(el.id) }}>
          <MemoTextMath el={el} rz={zoomOf(el.id)} />
        </div>
      ))}
    </div>
  )
}

type BodyProps = { el: Exclude<ReturnType<Editor['scene']['get']>, undefined>; rz: number; focused: boolean; editor: Editor; presses: Map<string, PressFn>; zooms: Map<string, ZoomFn>
  onState: (id: string, state: GraphState) => void; hover: [number, number] | null }

/** One live element: it renders when its own element, the render zoom or its focus changes, never for a move of another. */
const EmbedBody = memo(function EmbedBody({ el, rz, focused, editor, presses, zooms, onState, hover }: BodyProps) {
  return el.type === 'graph'
    ? <GraphView el={el as GraphElement} rz={rz} focused={focused} onState={onState} />
    : el.type === 'notebook'
      ? <NotebookEmbed el={el as NotebookElement} editor={editor} rz={rz} focused={focused} />
      : el.type === 'notebook-output'
        ? <NotebookOutputEmbed el={el as NotebookOutputElement} editor={editor} rz={rz} />
        : el.type === 'web'
          ? <WebView el={el as WebElement} rz={rz} focused={focused} editor={editor} presses={presses} zooms={zooms} />
          : <MatrixView el={el as MatrixElement} rz={rz} hover={hover} />
}, (a, b) => a.el === b.el && a.rz === b.rz && a.focused === b.focused && a.editor === b.editor && a.presses === b.presses && a.zooms === b.zooms && a.onState === b.onState
  && (a.hover === b.hover || (!!a.hover && !!b.hover && a.hover[0] === b.hover[0] && a.hover[1] === b.hover[1])))

const MemoTextMath = memo(TextMathView)
