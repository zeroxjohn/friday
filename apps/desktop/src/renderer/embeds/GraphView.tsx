// One graph on the board, live: the spec drawn with Mafs (MIT), its labels with KaTeX, its sliders as range inputs. It is
// drawn at its real size on screen (width × the render zoom), never CSS-scaled while the person uses it, because Mafs
// reads drags and pans in screen pixels. Slider moves and point drags stay local until the gesture ends, then go to
// the element as one undo step (onState).
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Coordinates, Line, Mafs, MovablePoint, Plot, Polyline, Vector, usePaneContext, useTransformContext, vec } from 'mafs'
import 'mafs/core.css'
import type { GraphColor, GraphState } from '../../shared/graphSpec'
import { slope } from '../../shared/mathExpr'
import type { GraphElement } from '../canvas/types'
import { MathText, texHtml } from '../math/tex'
import { autoLevels, compileGraph, contourSegments, graphLayout, niceStep, resolveGraph, tangentX } from './model'

type V2 = [number, number]
const C = (c: GraphColor | undefined, fallback: GraphColor = 'blue') => 'var(--g-' + (c ?? fallback) + ')'
const fmt = (n: number) => {
  if (n === 0) return '0'
  const a = Math.abs(n)
  const s = a >= 1e4 || a < 1e-3 ? n.toExponential(1).replace('e+', 'e') : String(Number(n.toPrecision(3)))
  return s.replace('-', '−')
}

/** A TeX label at a graph point, offset up and right by d px (attach sw: the label's bottom-left corner sits there). */
function Label({ at, tex, color, d = 6, attach = 'sw' }: { at: V2; tex: string; color: string; d?: number; attach?: 'sw' | 'se' | 'nw' | 'w' }) {
  const { viewTransform, userTransform } = useTransformContext()
  const [px, py] = vec.transform(at, vec.matrixMult(viewTransform, userTransform))
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null
  const tx = attach === 'se' || attach === 'w' ? '-100%' : '0'
  const ty = attach === 'nw' ? '0' : attach === 'w' ? '-50%' : '-100%'
  const dx = attach === 'se' || attach === 'w' ? -d : d, dy = attach === 'nw' ? d : attach === 'w' ? 0 : -d
  return (
    <foreignObject x={px - 400} y={py - 400} width={800} height={800} pointerEvents="none">
      <div className="graph-label" style={{ left: 400 + dx, top: 400 + dy, translate: tx + ' ' + ty, color }} dangerouslySetInnerHTML={{ __html: texHtml(tex) }} />
    </foreignObject>
  )
}

/** A dot of radius r px, drawn the same at every zoom of the graph. */
function Dot({ at, color, r }: { at: V2; color: string; r: number }) {
  const { viewTransform, userTransform } = useTransformContext()
  const [px, py] = vec.transform(at, vec.matrixMult(viewTransform, userTransform))
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null
  return <circle cx={px} cy={py} r={r} style={{ fill: color }} />
}

/** Axes and grid with a tick step that fits the part of the plane in view, so a pan or zoom keeps them readable. */
function Axes({ grid }: { grid: boolean }) {
  const { xPaneRange, yPaneRange } = usePaneContext()
  const xs = niceStep(xPaneRange[1] - xPaneRange[0]), ys = niceStep(yPaneRange[1] - yPaneRange[0])
  return <Coordinates.Cartesian subdivisions={false} xAxis={{ lines: grid ? xs : false, labels: fmt }} yAxis={{ lines: grid ? ys : false, labels: fmt }} />
}

/** Level curves of f over the part of the plane in view (marching squares). */
function Contours({ f, levels, color, weight }: { f: (x: number, y: number) => number; levels: number[] | null; color: string; weight: number }) {
  const { xPaneRange, yPaneRange } = usePaneContext()
  const { viewTransform, userTransform } = useTransformContext()
  const m = vec.matrixMult(viewTransform, userTransform)
  const key = [...xPaneRange, ...yPaneRange].map((v) => v.toPrecision(4)).join()
  const d = useMemo(() => {
    const ls = levels ?? autoLevels(f, xPaneRange, yPaneRange)
    return contourSegments(f, xPaneRange, yPaneRange, ls).map(([a, b]) => {
      const [ax, ay] = vec.transform(a, m), [bx, by] = vec.transform(b, m)
      return 'M' + ax.toFixed(1) + ' ' + ay.toFixed(1) + 'L' + bx.toFixed(1) + ' ' + by.toFixed(1)
    }).join('')
  }, [f, levels, key, m[0], m[1], m[2], m[3], m[4], m[5]])
  return <path d={d} style={{ stroke: color, strokeWidth: weight, fill: 'none', opacity: 0.55 }} />
}

export const GraphView = memo(function GraphView({ el, rz, focused, onState }: {
  el: GraphElement
  /** The zoom it is drawn at: board units × rz = screen px. */
  rz: number
  focused: boolean
  onState: (id: string, state: GraphState) => void
}) {
  const compiled = compileGraph(el.spec)
  const [live, setLive] = useState<GraphState>(el.state ?? {})
  // an undo, a redo or another writer changed the saved state: show it
  useEffect(() => setLive(el.state ?? {}), [el.state])
  const liveRef = useRef(live)
  liveRef.current = live
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = root.current
    if (!node) return
    const commit = () => onState(el.id, liveRef.current)
    const later = () => requestAnimationFrame(commit)
    node.addEventListener('pointerup', later, true)
    node.addEventListener('change', commit)
    node.addEventListener('keyup', later)
    return () => { node.removeEventListener('pointerup', later, true); node.removeEventListener('change', commit); node.removeEventListener('keyup', later) }
  }, [el.id, onState])

  const r = useMemo(() => (compiled.ok ? resolveGraph(compiled.c, live) : null), [compiled, live])
  if (!compiled.ok || !r) {
    return (
      <div className="graph-card graph-error" style={{ '--gz': rz } as CSSProperties}>
        <p>This graph's spec has problems:</p>
        <ul>{(compiled.ok ? [] : compiled.errors).slice(0, 6).map((e, i) => <li key={i}>{e}</li>)}</ul>
      </div>
    )
  }
  const spec = r.spec
  const L = graphLayout(spec, el.width, el.height)
  const px = (n: number) => n * rz
  const w = 2.5 * rz
  const setParam = (name: string, v: number) => setLive((s) => ({ ...s, params: { ...s.params, [name]: v } }))
  const setPoint = (id: string, p: V2) => setLive((s) => ({ ...s, points: { ...s.points, [id]: p } }))
  const span = (a: V2) => a[1] - a[0]
  const inY = (y: number) => y >= spec.y[0] && y <= spec.y[1]

  /** Where a curve's label goes: a point on it near the right, inside the y range. */
  const labelAt = (f: (x: number) => number, dom: V2): V2 | null => {
    for (const k of [0.78, 0.7, 0.86, 0.6, 0.5, 0.92, 0.4, 0.3]) {
      const x = dom[0] + span(dom) * k, y = f(x)
      if (Number.isFinite(y) && inY(y) && y < spec.y[1] - span(spec.y) * 0.08) return [x, y]
    }
    return null
  }

  return (
    <div ref={root} className="graph-card" style={{ '--gz': rz } as CSSProperties}>
      {L.title && <div className="graph-title" style={{ left: px(L.title.x), height: px(L.title.h), width: px(L.title.w) }}><span><MathText text={spec.title!} /></span></div>}
      <div className="graph-plot" style={{ left: px(L.plot.x), top: px(L.plot.y), width: px(L.plot.w), height: px(L.plot.h) }}>
        <Mafs width={px(L.plot.w)} height={px(L.plot.h)} viewBox={{ x: spec.x, y: spec.y, padding: 0 }} preserveAspectRatio={false}
          pan={focused} zoom={focused ? { min: 0.1, max: 10 } : false}>
          <Axes grid={spec.grid !== false} />
          {(spec.fields ?? []).map((f, i) => {
            const field = r.fields[i]
            const step = f.step ?? niceStep(span(spec.x), 12)
            // the longest arrow is 0.8 of the grid step; the others keep their length relative to it
            let big = 1e-9
            for (let a = spec.x[0]; a <= spec.x[1]; a += step) for (let b = spec.y[0]; b <= spec.y[1]; b += step) big = Math.max(big, Math.hypot(...field.at([a, b])))
            const k = (0.8 * step) / big
            return (
              <g key={'f' + i}>
                {f.contours && field.level && <Contours f={field.level} levels={Array.isArray(f.contours) ? f.contours : null} color={C(f.color, 'gray')} weight={1.25 * rz} />}
                <Plot.VectorField xy={(p) => { const v = field.at(p); return [v[0] * k, v[1] * k] }} step={step} color={C(f.color, 'gray')} />
              </g>
            )
          })}
          {(spec.plots ?? []).map((p, i) => {
            const dashed = p.style === 'dashed' ? 'dashed' : 'solid'
            if (p.kind === 'function') {
              const f = r.fn(i)!
              const dom = (p.domain ?? spec.x) as V2
              const at = p.label ? labelAt(f, dom) : null
              const d = p.derivative ? (typeof p.derivative === 'object' ? p.derivative : {}) : null
              const df = (x: number) => slope(f, x)
              const dAt = d?.label ? labelAt(df, dom) : null
              const tx = tangentX(p, r)
              return (
                <g key={'p' + i}>
                  <Plot.OfX y={f} domain={p.domain as V2 | undefined} color={C(p.color)} style={dashed} weight={w} />
                  {d && <Plot.OfX y={df} domain={p.domain as V2 | undefined} color={C(d.color ?? p.color)} style="dashed" weight={w * 0.8} />}
                  {tx !== null && Number.isFinite(f(tx)) && <Line.PointSlope point={[tx, f(tx)]} slope={slope(f, tx)} color={C('gray')} style="dashed" weight={1.5 * rz} />}
                  {at && <Label at={at} tex={p.label!} color={C(p.color)} />}
                  {dAt && <Label at={dAt} tex={d!.label!} color={C(d!.color ?? p.color)} attach="nw" />}
                </g>
              )
            }
            if (p.kind === 'parametric') {
              const xy = r.xy(i)!
              const mid = xy(p.t[0] + span(p.t as V2) * 0.75)
              return (
                <g key={'p' + i}>
                  <Plot.Parametric xy={xy} domain={p.t as V2} color={C(p.color)} style={dashed} weight={w} />
                  {p.label && <Label at={mid} tex={p.label} color={C(p.color)} />}
                </g>
              )
            }
            const pts = p.y.map((y, k) => [p.x?.[k] ?? k, y] as V2)
            const last = pts[pts.length - 1]
            return (
              <g key={'p' + i}>
                <Polyline points={pts} color={C(p.color)} weight={w} fillOpacity={0} strokeStyle={dashed} />
                {p.dots && pts.length <= 200 && pts.map((q, k) => <Dot key={k} at={q} color={C(p.color)} r={2.5 * rz} />)}
                {p.label && <Label at={last} tex={p.label} color={C(p.color)} attach="se" />}
              </g>
            )
          })}
          {(spec.lines ?? []).map((l, i) => {
            const color = C(l.color, 'gray'), style = l.style ?? 'solid', weight = 1.5 * rz
            const x0 = spec.x[0], y1 = spec.y[1]
            let line, at: V2
            if (l.x !== undefined) { line = <Line.ThroughPoints point1={[l.x, 0]} point2={[l.x, 1]} color={color} style={style} weight={weight} />; at = [l.x, y1 - span(spec.y) * 0.08] }
            else if (l.y !== undefined) { line = <Line.ThroughPoints point1={[0, l.y]} point2={[1, l.y]} color={color} style={style} weight={weight} />; at = [x0 + span(spec.x) * 0.04, l.y] }
            else if (l.through) { line = <Line.ThroughPoints point1={l.through[0]} point2={l.through[1]} color={color} style={style} weight={weight} />; at = l.through[1] }
            else { line = <Line.Segment point1={l.segment![0]} point2={l.segment![1]} color={color} style={style} weight={weight} />; at = l.segment![1] }
            return <g key={'l' + i}>{line}{l.label && <Label at={at} tex={l.label} color={color} attach={l.x !== undefined ? 'nw' : 'sw'} />}</g>
          })}
          {r.vectors.map((v, i) => {
            const s = spec.vectors![i]
            return <g key={'v' + i}><Vector tail={v.from} tip={v.to} color={C(s.color, 'ink')} weight={2 * rz} />{s.label && <Label at={v.to} tex={s.label} color={C(s.color, 'ink')} />}</g>
          })}
          {r.descents.map((path, i) => {
            const color = C(spec.descents![i].color, 'orange')
            return path.length > 1 && (
              <g key={'d' + i}>
                <Polyline points={path} color={color} weight={1.75 * rz} fillOpacity={0} />
                {path.slice(1).map((q, k) => <Dot key={k} at={q} color={color} r={3 * rz} />)}
              </g>
            )
          })}
          {r.points.map((p, i) => {
            const color = C(p.color, 'ink')
            const label = p.label === 'auto' ? '(' + fmt(p.at[0]) + ',\\ ' + fmt(p.at[1]) + ')' : p.label
            const dom = (() => { const on = spec.points![i].on; const plot = on ? spec.plots!.find((q) => q.id === on) : undefined; return (plot?.kind === 'function' && plot.domain) || spec.x })()
            return (
              <g key={'pt' + i}>
                {p.draggable && p.id
                  ? <MovablePoint point={p.at} color={color} onMove={([x, y]) => setPoint(p.id!, p.on ? [x, p.on(x)] : [x, y])}
                    constrain={p.on ? ([x]) => { const c = Math.min(dom[1], Math.max(dom[0], x)); return [c, p.on!(c)] } : undefined} />
                  : <Dot at={p.at} color={color} r={4.5 * rz} />}
                {label && <Label at={p.at} tex={label} color={color} d={8 * rz} />}
              </g>
            )
          })}
        </Mafs>
      </div>
      {L.sliders && (
        <div className="graph-sliders" style={{ left: px(L.sliders.x), top: px(L.sliders.y), width: px(L.sliders.w), height: px(L.sliders.h) }}>
          {spec.params!.map((p) => {
            const v = r.params[p.name]
            return (
              <label key={p.name} className="graph-slider" style={{ height: px(36) }}>
                <span className="graph-slider-name" dangerouslySetInnerHTML={{ __html: texHtml(p.label ?? p.name) }} />
                <input type="range" min={p.min} max={p.max} step={p.step ?? (p.max - p.min) / 200} value={v} tabIndex={focused ? 0 : -1}
                  style={{ '--fill': ((v - p.min) / (p.max - p.min)) * 100 + '%' } as CSSProperties}
                  onChange={(e) => setParam(p.name, Number(e.target.value))} aria-label={p.name} />
                <span className="graph-slider-value">{fmt(v)}</span>
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}, (a, b) => a.el.spec === b.el.spec && a.el.state === b.el.state && a.el.width === b.el.width && a.el.height === b.el.height && a.el.id === b.el.id && a.rz === b.rz && a.focused === b.focused && a.onState === b.onState)
