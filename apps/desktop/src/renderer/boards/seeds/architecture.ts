import type { Element } from '../../canvas/types'
import { SEEDS } from '../../../shared/seeds'
import { Diagram, type Look, type Measure } from './diagram'

// friday's architecture, drawn with friday's own elements: the source of the "friday architecture" board. The board is
// built from this file each time it is added, so change it when the architecture changes, and bump its version in
// shared/seeds.ts so libraries with an unedited copy get the new one. layoutCheck.ts keeps the layout roomy.
//
// The story, left to right: you draw on the canvas, agents work through one MCP server, and both write the same
// compare-and-set patches to the board library. Dashed is not built yet. Colours are friday's canvas palette
// (ui/Properties.tsx) plus Square Blue for the one server every agent goes through.

export const ARCHITECTURE_TITLE = SEEDS.architecture.title
export const ARCHITECTURE_SOURCE = 'seed:architecture'

const INK = '#1e1e1e'
const MUTED = '#6b6b6b'
const SQUARE_BLUE = '#004bff'
const TILE = '#f7f7f4'

const CANVAS: Look = { stroke: '#1971c2', fill: '#ffffff' }
const LIBRARY: Look = { stroke: '#f08c00', fill: '#ffec99', strokeWidth: 2.5 }
const SERVER: Look = { stroke: SQUARE_BLUE, fill: '#a5d8ff', strokeWidth: 3 }
const BACKEND: Look = { stroke: '#2f9e44', fill: '#b2f2bb' }
const OUTSIDE: Look = { stroke: INK, fill: 'transparent', roughness: 2, strokeWidth: 1.5 }
const LATER: Look = { stroke: '#9b9b96', ink: '#8a8a85', subInk: '#8a8a85', fill: 'transparent', strokeStyle: 'dashed' }
const FRAME: Look = { stroke: TILE, fill: TILE, roughness: 0 }

/** Room between boxes joined by a labelled arrow: the label plus generous air on each side of it. */
const SPAN = 280
/** Room between boxes joined by an arrow with no label, or a short vertical one. */
const STEP = 110

export function buildArchitecture(measure: Measure): Element[] {
  const d = new Diagram(measure, {
    stroke: INK, fill: '#ffffff', fillStyle: 'solid', ink: INK, subInk: MUTED, strokeStyle: 'solid',
    strokeWidth: 2, roughness: 1, font: 'hand', size: 28, shape: 'rectangle',
  })

  const title = d.text(0, 0, ARCHITECTURE_TITLE, { size: 56 })
  const lede = d.text(0, title.height + 44, 'You draw on the canvas. Agents edit the same board.\nDashed: not built yet.', { size: 24, ink: MUTED })
  const top = lede.y + lede.height + 72

  // ---------- the canvas: a tile with editor, scene and renderer, top to bottom ----------
  const parts = [['editor', 'Editor', 'tools, undo'], ['scene', 'Scene', 'the elements'], ['renderer', 'Renderer', 'hand-drawn strokes']] as const
  const sizes = parts.map(([, t, s]) => d.fit(t, s, CANVAS))
  const cw = Math.max(...sizes.map((s) => s.w)), ch = Math.max(...sizes.map((s) => s.h))
  const pad = 52
  const frameTitleH = measure('Canvas', 30, 'hand').height
  const first = top + 26 + frameTitleH + 56
  const frameH = first - top + 3 * ch + 2 * STEP + pad
  const frame = d.frame('canvas', 0, top, cw + 2 * pad, frameH, 'Canvas', FRAME)
  parts.forEach(([name, t, s], i) => d.box(name, pad, first + i * (ch + STEP), cw, ch, t, s, CANVAS))
  d.arrow('editor', 'scene')
  d.arrow('scene', 'renderer')
  const scene = d.get('scene')
  const midY = scene.y + scene.height / 2

  // ---------- the board library, level with the scene ----------
  const lib = d.fit('Board library', 'friday.db, SQLite\ncompare-and-set patches', LIBRARY)
  const libX = frame.x + frame.width + SPAN
  d.box('library', libX, midY - lib.h / 2, lib.w, lib.h, 'Board library', 'friday.db, SQLite\ncompare-and-set patches', LIBRARY)
  const library = d.get('library')
  const at = (box: Element, y: number) => (y - box.y) / box.height
  const upper = scene.y + scene.height * 0.28, lower = scene.y + scene.height * 0.72
  d.arrow('scene', 'library', { label: 'patch', from: [1, 0.28], to: [0, at(library, upper)] })
  d.arrow('library', 'scene', { label: 'agent edits', side: 'below', from: [0, at(library, lower)], to: [1, 0.72] })

  // ---------- the friday-board MCP server, level with the library ----------
  const srv = d.fit('friday-board MCP', 'localhost HTTP + stdio shim', SERVER)
  const srvX = library.x + library.width + SPAN - 20
  d.box('server', srvX, midY - srv.h / 2, srv.w, srv.h, 'friday-board MCP', 'localhost HTTP + stdio shim', SERVER)
  const server = d.get('server')
  d.arrow('server', 'library', { label: 'patch' })

  // ---------- who calls it: outside agents above, friday's own agent backend below ----------
  const out = d.fit('Outside agents', 'Claude Code, Codex, Cursor', OUTSIDE)
  d.box('outside', server.x + (server.width - out.w) / 2, server.y - SPAN + 60 - out.h, out.w, out.h, 'Outside agents', 'Claude Code, Codex, Cursor', OUTSIDE)
  d.arrow('outside', 'server', { label: 'stdio' })
  const be = d.fit('Agent backend', 'Claude Agent SDK\non your Claude Code login', BACKEND)
  d.box('backend', server.x + (server.width - be.w) / 2, server.y + server.height + SPAN - 60, be.w, be.h, 'Agent backend', 'Claude Agent SDK\non your Claude Code login', BACKEND)
  d.arrow('backend', 'server', { label: 'HTTP' })
  const backend = d.get('backend')

  // ---------- later: sync above the library, the AI UI beside the agent backend ----------
  const sync = d.fit('Sync', 'Durable Objects + R2', LATER)
  d.box('sync', library.x + (library.width - sync.w) / 2, library.y - SPAN + 60 - sync.h, sync.w, sync.h, 'Sync', 'Durable Objects + R2', LATER)
  d.arrow('library', 'sync', { label: 'events', look: LATER })
  const ui = d.fit('AI UI', 'to be redesigned', LATER)
  const uiY = backend.y + (backend.height - ui.h) / 2
  d.box('ui', library.x + (library.width - ui.w) / 2, uiY, ui.w, ui.h, 'AI UI', 'to be redesigned', LATER)
  d.arrow('ui', 'backend', { label: 'calls', look: LATER })

  return d.elements
}
