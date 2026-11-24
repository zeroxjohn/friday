import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { migrateUserData } from '../src/main/userdata'
import { ARCHITECTURE_SOURCE, ARCHITECTURE_TITLE, buildArchitecture } from '../src/renderer/boards/seeds/architecture'
import { checkLayout } from '../src/renderer/boards/seeds/layoutCheck'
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
  const texts = els.filter((e): e is TextElement => e.type === 'text')
  const boxes = els.filter((e) => e.type === 'rectangle' && e.groupIds.length)
  const label = (box: Element) => texts.find((t) => t.groupIds[0] === box.groupIds[0])!.text
  const box = (t: string) => boxes.find((b) => label(b) === t)!
  const linked = (from: string, to: string) => els.some((e) => e.type === 'arrow' && e.startBinding?.elementId === box(from).id && e.endBinding?.elementId === box(to).id)

  it('draws the canvas, the library, the MCP server, both kinds of agent and the later parts, in a few words each', () => {
    for (const s of ['Editor', 'Scene', 'Renderer', 'Board library', 'friday.db, SQLite\ncompare-and-set patches', 'friday-board MCP', 'localhost HTTP + stdio shim',
      'Agent backend', 'Claude Agent SDK\non your Claude Code login', 'Outside agents', 'Claude Code, Codex, Cursor', 'Sync', 'Durable Objects + R2', 'AI UI', 'to be redesigned'])
      expect(texts.map((t) => t.text)).toContain(s)
    for (const line of texts.flatMap((t) => t.text.split('\n'))) expect(line.split(' ').length, line).toBeLessThanOrEqual(10)
  })

  it('wires both writers to the library through compare-and-set patches, and both kinds of agent through the server', () => {
    expect(linked('Scene', 'Board library')).toBe(true)
    expect(linked('Board library', 'Scene')).toBe(true)
    expect(linked('friday-board MCP', 'Board library')).toBe(true)
    expect(linked('Agent backend', 'friday-board MCP')).toBe(true)
    expect(linked('Outside agents', 'friday-board MCP')).toBe(true)
    expect(linked('AI UI', 'Agent backend')).toBe(true)
    expect(linked('Board library', 'Sync')).toBe(true)
  })

  it('binds every arrow at both ends to a shape on the board', () => {
    const arrows = els.filter((e): e is LinearElement => e.type === 'arrow')
    expect(arrows.length).toBeGreaterThan(6)
    for (const a of arrows) {
      expect(byId.get(a.startBinding!.elementId)?.type).toBe('rectangle')
      expect(byId.get(a.endBinding!.elementId)?.type).toBe('rectangle')
    }
  })

  it('uses the hand font only, dashes exactly the parts not built yet, and passes the layout check (e2e repeats it with the real fonts)', () => {
    expect(new Set(texts.map((t) => t.fontFamily))).toEqual(new Set(['hand']))
    expect(boxes.filter((b) => b.strokeStyle === 'dashed').map(label).sort()).toEqual(['AI UI', 'Sync'])
    expect(checkLayout(els, measure)).toEqual([])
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

describe('seed versions', () => {
  const v1 = (store: BoardStore, edits = 0) => {
    const b = store.create({ title: ARCHITECTURE_TITLE, elements: [{ id: 'old', type: 'text', x: 0, y: 0, width: 10, height: 10, text: 'v1' }], source: ARCHITECTURE_SOURCE })
    store.db.exec("DELETE FROM settings WHERE key IN ('seed:architecture:version', 'seed:architecture:rev')")
    for (let i = 0; i < edits; i++) store.patch({ id: b.id, baseRev: 1 + i, put: [{ id: 'mine' + i, z: 'a' + i, el: { id: 'mine' + i, type: 'rectangle', x: 0, y: 0, width: 5, height: 5 } }], del: [] })
    return b
  }
  const els = buildArchitecture(measure) as unknown as Record<string, unknown>[]

  it('replaces an unedited older copy in place, once: same board, title and list place, new scene, one event', () => {
    const store = new BoardStore(join(tmp(), 'friday.db'))
    const b = v1(store)
    expect(store.seed('architecture')).toEqual({ due: true, existing: b.id, replace: true })
    const after = store.reseed('architecture', b.id, els)!
    expect(after).toMatchObject({ id: b.id, title: ARCHITECTURE_TITLE, rev: 2, elementCount: els.length })
    const scene = JSON.parse(store.open(b.id).elements) as Element[]
    expect(scene.some((e) => e.id === 'old')).toBe(false)
    expect(scene.length).toBe(els.length)
    expect(store.list().boards.length).toBe(1)
    expect(store.getSetting('seed:architecture:version')).toBe('2')
    expect(store.seed('architecture')).toEqual({ due: false, existing: null })
    store.close()
  })

  it('keeps an edited older copy and asks for the new one beside it, titled with its version, once', () => {
    const store = new BoardStore(join(tmp(), 'friday.db'))
    const b = v1(store, 1)
    const due = store.seed('architecture')
    expect(due).toEqual({ due: true, existing: null, title: ARCHITECTURE_TITLE + ' (v2)' })
    expect(store.reseed('architecture', b.id, els)).toBeNull()
    const v2 = store.create({ title: due.title, elements: els, source: ARCHITECTURE_SOURCE })
    expect(store.seed('architecture')).toEqual({ due: false, existing: null })
    expect(JSON.parse(store.open(b.id).elements).map((e: Element) => e.id).sort()).toEqual(['mine0', 'old'])
    expect(store.list().boards.map((x) => x.title).sort()).toEqual([ARCHITECTURE_TITLE, ARCHITECTURE_TITLE + ' (v2)'])
    expect(store.getSetting('seed:architecture')).toBe(v2.id)
    store.close()
  })

  it('counts a renamed copy as edited, and leaves a deleted one gone', () => {
    const store = new BoardStore(join(tmp(), 'friday.db'))
    const b = v1(store)
    store.rename(b.id, 'My map')
    expect(store.seed('architecture').title).toBe(ARCHITECTURE_TITLE + ' (v2)')
    const c = new BoardStore(join(tmp(), 'friday.db'))
    const d = v1(c)
    c.trash(d.id)
    expect(c.seed('architecture')).toEqual({ due: false, existing: null })
    expect(c.getSetting('seed:architecture:version')).toBe('2')
    store.close()
    c.close()
  })

  it('refuses to reseed a board that is not the seed, or that changed after seed() looked', () => {
    const store = new BoardStore(join(tmp(), 'friday.db'))
    const b = v1(store)
    const other = store.create({ title: ARCHITECTURE_TITLE })
    expect(store.reseed('architecture', other.id, els)).toBeNull()
    expect(store.seed('architecture').replace).toBe(true)
    store.patch({ id: b.id, baseRev: 1, put: [], del: ['old'] })
    expect(store.reseed('architecture', b.id, els)).toBeNull()
    store.close()
  })

  it('records the current version for a new library, so nothing is due again', () => {
    const store = new BoardStore(join(tmp(), 'friday.db'))
    store.create({ title: ARCHITECTURE_TITLE, elements: els, source: ARCHITECTURE_SOURCE })
    expect(store.getSetting('seed:architecture:version')).toBe('2')
    expect(store.seed('architecture')).toEqual({ due: false, existing: null })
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
