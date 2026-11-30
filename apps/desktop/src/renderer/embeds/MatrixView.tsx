// A matrix on the board, live: a heatmap in plain SVG, in board units (its viewBox), so it scales like a shape. The
// colours are friday's tokens mixed with the card's surface, so the scale reads in both themes. The value under the
// pointer is shown without a focus: the board passes the hovered cell in (BoardEmbeds), and the press still goes to
// the board, so the matrix moves and resizes like any shape. The value is drawn in a layer of its own over the window,
// not in the card, which clips: a cell in the top row put it above the card's edge, where it was cut.
import { memo, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { matrixScale, parseMatrixSpec, scaleAt, type MatrixSpec } from '../../shared/matrixSpec'
import type { MatrixElement } from '../canvas/types'
import { MathText } from '../math/tex'

const cache = new WeakMap<object, ReturnType<typeof parseMatrixSpec>>()
export function checkedMatrix(raw: unknown) {
  if (!raw || typeof raw !== 'object') return parseMatrixSpec(raw)
  let r = cache.get(raw)
  if (!r) cache.set(raw, (r = parseMatrixSpec(raw)))
  return r
}

/** Where things sit in a matrix card, in board units. */
export function matrixLayout(s: MatrixSpec, w: number, h: number) {
  const pad = 12
  const top = s.title ? 36 : pad
  const colTitle = s.colTitle ? 22 : 0, colLabels = s.cols ? 26 : 0
  const rowTitle = s.rowTitle ? 22 : 0
  const rowLabels = s.rows ? Math.min(140, 16 + 7.5 * Math.max(...s.rows.map((r) => r.length))) : 0
  const x = pad + rowTitle + rowLabels, y = top + colTitle + colLabels
  const grid = { x, y, w: Math.max(10, w - x - pad), h: Math.max(10, h - y - 40) }
  const rows = s.values.length, cols = s.values[0].length
  return {
    pad, top, grid, rows, cols, cw: grid.w / cols, ch: grid.h / rows,
    colTitle: colTitle ? { x: grid.x + grid.w / 2, y: top + 14 } : null,
    rowTitle: rowTitle ? { x: pad + 8, y: grid.y + grid.h / 2 } : null,
    legend: { x: grid.x, y: grid.y + grid.h + 16, w: Math.min(grid.w, 180), h: 6 },
  }
}

/** The cell at a point in the card (board units), or null. */
export function cellAt(s: MatrixSpec, w: number, h: number, lx: number, ly: number): [number, number] | null {
  const L = matrixLayout(s, w, h)
  const c = Math.floor((lx - L.grid.x) / L.cw), r = Math.floor((ly - L.grid.y) / L.ch)
  return r >= 0 && r < L.rows && c >= 0 && c < L.cols ? [r, c] : null
}

/** A cell's fill: the scale's colour mixed into the card's surface by how far along the scale the value is. */
const fill = (t: number) => 'color-mix(in oklab, ' + (t < 0 ? 'var(--fd-danger)' : 'var(--fd-blue)') + ' ' + Math.round(Math.abs(t) * 100) + '%, var(--fd-surface))'
const fmt = (v: number, d: number) => (Math.abs(v) >= 1e4 ? v.toExponential(1) : v.toFixed(d)).replace('-', '−')

const TIP_GAP = 6, TIP_EDGE = 8

/**
 * The value under the pointer, fixed over the window: above the hovered cell, below it when there is no room above, and
 * kept inside the window at its sides. It follows the cell every frame, so a pan or a zoom under a still pointer moves it
 * too (the card moves by a transform that React does not see).
 */
function MatrixTip({ cell, rz, children }: { cell: RefObject<SVGRectElement | null>; rz: number; children: ReactNode }) {
  const tip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    let raf = 0
    const place = () => {
      const t = tip.current, c = cell.current?.getBoundingClientRect()
      if (t && c) {
        const w = t.offsetWidth, h = t.offsetHeight, gap = TIP_GAP * rz
        const above = c.top - gap - h
        const y = above >= TIP_EDGE ? above : Math.min(c.bottom + gap, innerHeight - TIP_EDGE - h)
        const x = Math.max(TIP_EDGE, Math.min(c.left + (c.width - w) / 2, innerWidth - TIP_EDGE - w))
        t.style.transform = 'translate(' + x + 'px, ' + y + 'px)'
        t.style.visibility = ''
      }
      raf = requestAnimationFrame(place)
    }
    place()
    return () => cancelAnimationFrame(raf)
  }, [cell, rz])
  return createPortal(<div ref={tip} className="matrix-tip" style={{ '--gz': rz, visibility: 'hidden' } as CSSProperties}>{children}</div>, document.body)
}

export const MatrixView = memo(function MatrixView({ el, rz, hover }: { el: MatrixElement; rz: number; hover: [number, number] | null }) {
  const hoverCell = useRef<SVGRectElement>(null)
  const checked = checkedMatrix(el.spec)
  if (!checked.ok) {
    return (
      <div className="graph-card graph-error" style={{ '--gz': rz } as CSSProperties}>
        <p>This matrix's spec has problems:</p>
        <ul>{checked.errors.slice(0, 6).map((e, i) => <li key={i}>{e}</li>)}</ul>
      </div>
    )
  }
  const s = checked.spec
  const w = el.width, h = el.height
  const L = matrixLayout(s, w, h)
  const sc = matrixScale(s)
  const d = s.decimals ?? 2
  const show = s.showValues ?? L.rows * L.cols <= 144
  const fs = Math.max(8, Math.min(13, L.ch * 0.36, (L.cw / (d + 3)) * 1.5))
  const hv = hover && hover[0] < L.rows && hover[1] < L.cols ? hover : null
  return (
    <div className="graph-card matrix-card" style={{ '--gz': rz } as CSSProperties}>
      {s.title && <div className="graph-title" style={{ left: 16 * rz, height: 36 * rz, width: (w - 24) * rz }}><span><MathText text={s.title} /></span></div>}
      <svg className="matrix-svg" width={w * rz} height={h * rz} viewBox={'0 0 ' + w + ' ' + h}>
        {L.colTitle && <text className="matrix-axis" x={L.colTitle.x} y={L.colTitle.y} textAnchor="middle">{s.colTitle}</text>}
        {L.rowTitle && <text className="matrix-axis" x={L.rowTitle.x} y={L.rowTitle.y} textAnchor="middle" transform={'rotate(-90 ' + L.rowTitle.x + ' ' + L.rowTitle.y + ')'}>{s.rowTitle}</text>}
        {s.cols?.map((c, j) => <text key={'c' + j} className="matrix-label" x={L.grid.x + (j + 0.5) * L.cw} y={L.grid.y - 9} textAnchor="middle">{c}</text>)}
        {s.rows?.map((r, i) => <text key={'r' + i} className="matrix-label" x={L.grid.x - 8} y={L.grid.y + (i + 0.5) * L.ch} textAnchor="end" dominantBaseline="central">{r}</text>)}
        {s.values.map((row, i) => row.map((v, j) => {
          const t = scaleAt(sc, v)
          return (
            <g key={i + ':' + j}>
              <rect x={L.grid.x + j * L.cw} y={L.grid.y + i * L.ch} width={L.cw} height={L.ch} style={{ fill: fill(t) }} className="matrix-cell" />
              {show && <text x={L.grid.x + (j + 0.5) * L.cw} y={L.grid.y + (i + 0.5) * L.ch} textAnchor="middle" dominantBaseline="central"
                className={'matrix-value' + (Math.abs(t) > 0.55 ? ' on-dark' : '')} style={{ fontSize: fs }}>{fmt(v, d)}</text>}
            </g>
          )
        }))}
        <rect x={L.grid.x} y={L.grid.y} width={L.grid.w} height={L.grid.h} className="matrix-frame" />
        {hv && <rect ref={hoverCell} x={L.grid.x + hv[1] * L.cw} y={L.grid.y + hv[0] * L.ch} width={L.cw} height={L.ch} className="matrix-hover" />}
        <defs>
          <linearGradient id={'mx-' + el.id}>
            {(sc.kind === 'diverging' ? [-1, -0.5, 0, 0.5, 1] : [0, 0.5, 1]).map((t, k, a) => <stop key={k} offset={(k / (a.length - 1)) * 100 + '%'} style={{ stopColor: fill(t) }} />)}
          </linearGradient>
        </defs>
        <rect x={L.legend.x} y={L.legend.y} width={L.legend.w} height={L.legend.h} rx={3} style={{ fill: 'url(#mx-' + el.id + ')' }} className="matrix-legend" />
        <text className="matrix-label" x={L.legend.x} y={L.legend.y + 20} textAnchor="start">{fmt(sc.lo, d)}</text>
        <text className="matrix-label" x={L.legend.x + L.legend.w} y={L.legend.y + 20} textAnchor="end">{fmt(sc.hi, d)}</text>
      </svg>
      {hv && (
        <MatrixTip cell={hoverCell} rz={rz}>
          {(s.rows?.[hv[0]] ?? 'row ' + (hv[0] + 1)) + ' → ' + (s.cols?.[hv[1]] ?? 'col ' + (hv[1] + 1))}
          <b>{fmt(s.values[hv[0]][hv[1]], Math.max(d, 3))}</b>
        </MatrixTip>
      )}
    </div>
  )
})
