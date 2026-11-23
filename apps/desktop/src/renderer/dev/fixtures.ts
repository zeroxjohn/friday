import { newId, newSeed } from '../canvas/scene'
import type { Element } from '../canvas/types'

/**
 * break-ui fixtures for the toolbar and the properties panel. Dev only: the toggle that loads
 * them renders only with ?breakui in the URL (scripts set it; the packaged app never does).
 * Each value is something a real board produces: an Excalidraw import, a paste, a typo.
 */
const base = (over: Partial<Element>): Element => ({
  id: newId(), type: 'rectangle', x: 0, y: 0, width: 200, height: 120, angle: 0, seed: newSeed(), version: 1,
  strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'hachure', strokeWidth: 2, strokeStyle: 'solid',
  roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false, ...over,
} as Element)

export const DEMO_NAME = 'Queue design'
export const WORST_NAME = 'Aleksandra Wiśniewska-Kowalczyk — Q3 onboarding flow, retries and dead-letter queue (final, v12, do not edit)'

export function demoBoard(): Element[] {
  return [
    base({ x: -300, y: -100 }),
    base({ type: 'ellipse', x: -40, y: -100 }),
    base({ type: 'text', x: -300, y: 60, width: 160, height: 25, text: 'Queue consumer', fontSize: 20, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25 } as Partial<Element>),
  ]
}

export function worstBoard(): Element[] {
  return [
    // a stroke colour from an import that is not in the palette, in a format the colour input cannot show
    base({ x: -420, y: -260, strokeColor: 'rgb(18, 52, 86)', backgroundColor: '#abc', fillStyle: 'cross-hatch', strokeWidth: 0.5, roughness: 0, opacity: 0, strokeStyle: 'dotted' }),
    // Excalidraw font size 13 and code font: no S/M/L/XL segment matches
    base({ type: 'text', x: -420, y: -80, width: 640, height: 100, fontSize: 13, fontFamily: 'code', textAlign: 'right', lineHeight: 1.25,
      text: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com\nThử nghiệm hàng đợi · طابور الرسائل · 再試行キュー 🧵🚦\n' + 'x'.repeat(1) } as Partial<Element>),
    // an arrow with heads friday maps but does not draw the same, and a line
    base({ type: 'arrow', x: 260, y: -200, width: 200, height: 80, points: [[0, 0], [200, 80]], startArrowhead: 'dot', endArrowhead: 'triangle', strokeColor: '#e03131' } as Partial<Element>),
    base({ type: 'line', x: 260, y: -60, width: 200, height: 80, points: [[0, 80], [100, 0], [200, 80]], backgroundColor: '#ffec99' } as Partial<Element>),
    base({ type: 'freedraw', x: 260, y: 60, width: 200, height: 40, points: Array.from({ length: 30 }, (_, i) => [i * 7, 20 + Math.sin(i / 3) * 18]), pressures: [] } as Partial<Element>),
    base({ type: 'diamond', x: -120, y: 80, width: 6000, height: 4000, strokeColor: '#ff00ff', angle: 0.3 }),
    base({ type: 'ellipse', x: 0, y: 200, width: 0.4, height: 0.4, locked: false }),
  ]
}
