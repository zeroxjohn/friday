import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { migrateUserData } from '../src/main/userdata'
import { ARCHITECTURE_SOURCE, ARCHITECTURE_TITLE, buildArchitecture } from '../src/renderer/boards/seeds/architecture'
import type { Element, LinearElement, TextElement } from '../src/renderer/canvas/types'

const measure = (text: string, size: number) => {
  const lines = text.split('\n')
  return { width: Math.ceil(Math.max(...lines.map((l) => l.length)) * size * 0.55), height: Math.ceil(lines.length * size * 1.25) }
}

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'friday-seed-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('architecture seed', () => {
  const els = buildArchitecture(measure)
  const byId = new Map(els.map((e) => [e.id, e]))
  const texts = els.filter((e): e is TextElement => e.type === 'text').map((e) => e.text)
  const boxes = els.filter((e) => e.type === 'rectangle' && e.groupIds.length)
  const frames = els.filter((e) => e.type === 'rectangle' && !e.groupIds.length)
  const label = (box: Element) => els.find((e): e is TextElement => e.type === 'text' && e.groupIds[0] === box.groupIds[0])!.text

  it('draws the processes, the tables, the save path, the link example and the later parts', () => {
    for (const s of ['Editor', 'Scene', 'Render cache', 'BoardSync', 'fridayDesktop', 'boards.patch()', 'Boards IPC', 'BoardStore',
      'boards', 'elements', 'board_events', 'sessions', 'messages', 'runs', 'tool_calls', 'links', 'provider_bindings',
      'message m_17', '\u201cthis box is wrong\u201d', 'Retry queue', 'Run #3', 'Changed to DLQ', 'refers_to', 'edited', 'made_by',
      'Claude Code CLI', 'Codex CLI', 'Provider adapters', 'Durable Object', 'R2 snapshots']) expect(texts).toContain(s)
    expect(texts.filter((t) => /^[1-6]$/.test(t)).sort()).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('binds every arrow at both ends to a shape on the board', () => {
    const arrows = els.filter((e): e is LinearElement => e.type === 'arrow')
    expect(arrows.length).toBeGreaterThan(15)
    for (const a of arrows) {
      expect(byId.get(a.startBinding!.elementId)?.type).toBe('rectangle')
      expect(byId.get(a.endBinding!.elementId)?.type).toBe('rectangle')
    }
  })

  it('wires the link example as message refers_to shape, run edited shape, note made_by run', () => {
    const box = (t: string) => boxes.find((b) => label(b) === t)!
    const linked = (from: string, to: string) => els.some((e) => e.type === 'arrow' && e.startBinding?.elementId === box(from).id && e.endBinding?.elementId === box(to).id)
    expect(linked('message m_17', 'Retry queue')).toBe(true)
    expect(linked('Run #3', 'Retry queue')).toBe(true)
    expect(linked('Changed to DLQ', 'Run #3')).toBe(true)
  })

  it('lays boxes out without overlaps, each inside a frame, later parts dashed', () => {
    const inside = (a: Element, b: Element) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height
    const overlap = (a: Element, b: Element) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    for (const [i, a] of boxes.entries()) {
      expect(frames.some((f) => inside(a, f)), label(a)).toBe(true)
      for (const b of boxes.slice(i + 1)) expect(overlap(a, b), label(a) + ' / ' + label(b)).toBe(false)
    }
    for (const b of boxes) expect(b.strokeStyle === 'dashed', label(b)).toBe(els.some((e) => e.type === 'text' && e.groupIds[0] === b.groupIds[0] && e.text.startsWith('later')))
  })

  it('makes fresh ids on every build, and stores and reopens with its bindings', () => {
    const again = buildArchitecture(measure)
    expect(again.length).toBe(els.length)
    expect(again.some((e) => byId.has(e.id))).toBe(false)
    const store = new BoardStore(join(tmp(), 'friday.db'))
    const b = store.create({ title: ARCHITECTURE_TITLE, elements: els as unknown as Record<string, unknown>[], source: ARCHITECTURE_SOURCE })
    const back = JSON.parse(store.open(b.id)!.elements) as Element[]
    expect(back.length).toBe(els.length)
    const arrow = back.find((e): e is LinearElement => e.type === 'arrow')!
    expect(arrow.startBinding).toEqual((byId.get(arrow.id) as LinearElement).startBinding)
    store.close()
  })
})

describe('seed once per library', () => {
  const arch = { title: ARCHITECTURE_TITLE, elements: [], source: ARCHITECTURE_SOURCE }
  it('is due in a new library, and never again once added, even after the board is deleted', () => {
    const store = new BoardStore(join(tmp(), 'friday.db'))
    expect(store.seed('architecture')).toEqual({ due: true, existing: null })
    const b = store.create(arch)
    expect(store.seed('architecture').due).toBe(false)
    store.trash(b.id)
    store.purge(b.id)
    expect(store.seed('architecture').due).toBe(false)
    store.close()
  })

  it('is due in a library that has boards but never got it, such as a migrated one', () => {
    const store = new BoardStore(join(tmp(), 'friday.db'))
    store.create({ title: 'Mine' })
    expect(store.seed('architecture')).toEqual({ due: true, existing: null })
    store.close()
  })

  it('shows a board an earlier build added (without the flag) once, and leaves a trashed one gone', () => {
    const dir = tmp()
    const store = new BoardStore(join(dir, 'friday.db'))
    const b = store.create(arch)
    store.db.exec("DELETE FROM settings WHERE key = 'seed:architecture'")
    expect(store.seed('architecture')).toEqual({ due: true, existing: b.id })
    expect(store.seed('architecture').due).toBe(false)
    store.db.exec("DELETE FROM settings WHERE key = 'seed:architecture'")
    store.trash(b.id)
    expect(store.seed('architecture').due).toBe(false)
    store.close()
  })
})

describe('userData migration', () => {
  it('copies the dev library (with what is still in its WAL), localStorage and prefs once, and never overwrites', () => {
    const from = tmp(), to = join(tmp(), 'friday')
    const dev = new BoardStore(join(from, 'friday.db'))
    dev.create({ title: 'Made in dev' })
    mkdirSync(join(from, 'Local Storage', 'leveldb'), { recursive: true })
    writeFileSync(join(from, 'Local Storage', 'leveldb', '000003.log'), 'friday:board')
    writeFileSync(join(from, 'prefs.json'), '{"theme":"dark"}')
    expect(migrateUserData(from, to).sort()).toEqual(['Local Storage', 'friday.db', 'prefs.json'])
    dev.close()
    const lib = new BoardStore(join(to, 'friday.db'))
    expect(lib.list().boards.map((b) => b.title)).toEqual(['Made in dev'])
    lib.close()
    expect(readFileSync(join(to, 'Local Storage', 'leveldb', '000003.log'), 'utf8')).toBe('friday:board')
    writeFileSync(join(from, 'prefs.json'), '{"theme":"light"}')
    expect(migrateUserData(from, to)).toEqual([])
    expect(readFileSync(join(to, 'prefs.json'), 'utf8')).toBe('{"theme":"dark"}')
  })

  it('does nothing without a dev folder', () => {
    const to = join(tmp(), 'friday')
    expect(migrateUserData(join(tmp(), 'missing'), to)).toEqual([])
  })
})
