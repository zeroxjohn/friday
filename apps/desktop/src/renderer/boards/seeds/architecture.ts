import type { Element } from '../../canvas/types'
import { Diagram, type Look, type Measure } from './diagram'

// friday's architecture, drawn with friday's own elements. This file is the source of the "friday architecture"
// board: the board is built from it each time it is added, so change this file when the architecture changes.
// Colours are Square's (tokens.css): white, black, the #F7F7F4 tile, and Square Blue only for the save path.

export const ARCHITECTURE_TITLE = 'friday architecture'
export const ARCHITECTURE_SOURCE = 'seed:architecture'

const INK = '#1e1e1e'
const MUTED = '#6b6b6b'
const BLUE = '#004bff'
const BLUE_TINT = '#e5edff'
const TILE = '#f7f7f4'
const LATER: Look = { stroke: '#9b9b96', ink: '#8a8a85', fill: 'transparent', dashed: true }
const SAVE: Look = { stroke: BLUE, ink: BLUE, strokeWidth: 2.5 }
const BACK: Look = { stroke: BLUE, ink: BLUE, strokeWidth: 1.5 }
const TILE_FRAME: Look = { stroke: TILE, fill: TILE }

export function buildArchitecture(measure: Measure): Element[] {
  const d = new Diagram(measure, { stroke: INK, fill: '#ffffff', ink: INK, dashed: false, strokeWidth: 2, font: 'normal', size: 24 })

  d.text(0, 0, ARCHITECTURE_TITLE, { size: 44 })
  d.text(0, 64, 'Drawn by src/renderer/boards/seeds/architecture.ts. Dashed is later.', { size: 18, ink: MUTED })
  d.text(760, 0, 'The save path', { size: 20, ink: BLUE })
  d.text(760, 30, '1  the scene\u2019s version changes\n2  BoardSync sends patch(baseRev)\n3  the bridge invokes boards IPC', { size: 17, ink: BLUE })
  d.text(1180, 30, '4  IPC checks the sender, validates\n5  rows + event rev n+1, one transaction\n6  the new rev comes back, or conflicts', { size: 17, ink: BLUE })

  // ---------- the three processes ----------
  d.frame('renderer', 0, 110, 590, 450, 'Renderer: React and canvas', TILE_FRAME)
  d.box('editor', 30, 180, 230, 85, 'Editor', 'tools, input, undo')
  d.box('scene', 330, 180, 230, 85, 'Scene', 'elements + version')
  d.box('cache', 30, 315, 230, 85, 'Render cache', 'static canvas')
  d.box('sync', 330, 315, 230, 85, 'BoardSync', 'diff, 400 ms debounce')
  d.box('sidebar', 330, 450, 230, 85, 'Sidebar', 'list, search, trash')
  d.text(30, 462, 'The editor owns the scene.\nBoardSync only reads it.', { size: 17, ink: MUTED })

  d.frame('bridge', 650, 110, 290, 450, 'Preload: the bridge', TILE_FRAME)
  d.box('api', 680, 180, 230, 85, 'fridayDesktop', 'window API, typed')
  d.box('patch', 680, 315, 230, 85, 'boards.patch()', 'IPC invoke', { stroke: BLUE })

  d.frame('main', 1000, 110, 600, 450, 'Main process: Electron', TILE_FRAME)
  d.box('shell', 1030, 180, 240, 85, 'App shell', 'menu, files, window')
  d.box('quit', 1330, 180, 240, 85, 'Quit', 'waits for the last save')
  d.box('ipc', 1030, 315, 240, 85, 'Boards IPC', 'sender check, validate')
  d.box('store', 1330, 315, 240, 85, 'BoardStore', 'CAS + per-element merge')

  d.arrow('editor', 'scene', { label: 'edits' })
  d.arrow('editor', 'cache', { label: 'draws' })
  d.arrow('sync', 'sidebar', { label: 'activity, thumbnail' })
  d.arrow('api', 'shell', { label: 'menu, files' })

  // ---------- the save path, numbered as in the key at the top ----------
  d.arrow('scene', 'sync', { label: '1', look: SAVE })
  d.arrow('sync', 'patch', { label: '2', from: [0.5, 0.35], to: [0.5, 0.35], look: SAVE })
  d.arrow('patch', 'ipc', { label: '3', from: [0.5, 0.35], to: [0.5, 0.35], look: SAVE })
  d.arrow('ipc', 'store', { label: '4', look: SAVE })

  // ---------- the library ----------
  d.frame('db', 1000, 610, 600, 280, 'friday.db (SQLite, WAL)', TILE_FRAME)
  d.text(1020, 662, '~/Library/Application Support/friday/', { size: 15, font: 'code', ink: MUTED })
  const tables = [['boards', 'elements', 'board_events'], ['sessions', 'messages', 'runs'], ['tool_calls', 'links', 'provider_bindings']]
  tables.forEach((row, r) => row.forEach((name, c) => {
    const look: Look = r === 0 ? { stroke: BLUE, fill: BLUE_TINT, strokeWidth: 1.5, font: 'code', size: 16 } : { strokeWidth: 1.5, font: 'code', size: 16 }
    d.box('t:' + name, 1020 + c * 190, 696 + r * 56, 180, 44, name, undefined, look)
  }))
  d.text(1020, 862, 'Rows 2 and 3: the AI side, in the schema, empty for now', { size: 15, ink: MUTED })

  d.arrow('store', 'db', { label: '5', to: [(1450 - 1000) / 600, 0], look: SAVE })
  d.arrow('patch', 'sync', { label: '6', side: 'below', from: [0.5, 0.75], to: [0.5, 0.75], look: BACK })
  d.arrow('ipc', 'patch', { from: [0.5, 0.75], to: [0.5, 0.75], look: BACK })

  // ---------- links, a worked example ----------
  d.frame('links', 0, 610, 940, 280, 'Links: a worked example', TILE_FRAME)
  d.box('m17', 30, 680, 300, 80, 'message m_17', '\u201cthis box is wrong\u201d')
  d.box('rq', 480, 680, 220, 80, 'Retry queue', 'a shape on a board', { fill: BLUE_TINT })
  d.box('run', 480, 800, 220, 70, 'Run #3', 'an agent run')
  d.box('note', 30, 800, 300, 70, 'Changed to DLQ', undefined, { font: 'hand', fill: '#fff6d6' })
  d.arrow('m17', 'rq', { label: 'refers_to' })
  d.arrow('run', 'rq', { label: 'edited' })
  d.arrow('note', 'run', { label: 'made_by' })
  d.text(730, 684, 'Each arrow is a\nlinks row: from,\nrelation, to. It\npoints at element\nids, so it survives\nmoves.', { size: 17, ink: MUTED })

  // ---------- later ----------
  d.frame('later', 0, 925, 1600, 260, 'Later: not built yet', LATER)
  d.text(30, 980, "Claude Code and Codex run as the user's own CLIs,\nt3code style; friday keeps its own copy of messages.\nEach board gets a Durable Object that syncs\nboard_events; R2 keeps snapshots for share links.", { size: 17, ink: LATER.ink })
  d.box('claude', 640, 1000, 240, 65, 'Claude Code CLI', 'later', LATER)
  d.box('codex', 640, 1100, 240, 65, 'Codex CLI', 'later', LATER)
  d.box('adapter', 1040, 1030, 240, 85, 'Provider adapters', 'later', LATER)
  d.box('do', 1330, 1000, 250, 65, 'Durable Object', 'later: one per board', LATER)
  d.box('r2', 1330, 1105, 250, 65, 'R2 snapshots', 'later: share links', LATER)
  d.arrow('claude', 'adapter', { look: LATER })
  d.arrow('codex', 'adapter', { look: LATER })
  d.arrow('adapter', 'db', { label: 'runs, messages', side: 'left', to: [(1160 - 1000) / 600, 1], look: LATER })
  d.arrow('db', 'do', { label: 'events after seq', side: 'left', from: [(1455 - 1000) / 600, 1], look: LATER })
  d.arrow('do', 'r2', { label: 'snapshots', look: LATER })

  return d.elements
}
