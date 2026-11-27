// A notebook's file (captain drive handoffs/notebook-spec.md §2 "Files"): named after its title, renamed with it, saved
// atomically, flushed on quit, recovered after a crash, reloaded when another program changes it, found again when it
// was renamed by hand or the index was lost, and moved into the project when its card moves to a project board.
// No kernel: these tests never start Python.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NotebookEvent } from '../src/shared/notebook'
import { NotebookService } from '../src/main/notebook/service'
import { fileStem, fromIpynb, tempPath, toIpynb } from '../src/main/notebook/store'

const SCRATCH = 'scratchboard1'
const PROJECT = 'projectboard1'
let root: string, userData: string, project: string, svc: NotebookService, events: NotebookEvent[]

const start = () => {
  const s = new NotebookService({ userData, projectDir: (b) => (b === PROJECT ? project : null), saveDelay: 10, watchMs: 0 })
  s.onEvent((e) => events.push(e))
  return s
}
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'))
const files = (dir: string) => readdirSync(dir).sort()
const saves = (id: string) => events.filter((e) => e.type === 'save' && e.notebookId === id).map((e) => (e as { state: string }).state)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'friday-nbfiles-'))
  userData = join(root, 'userData')
  project = join(root, 'project')
  mkdirSync(project, { recursive: true })
  events = []
  svc = start()
})
afterEach(() => {
  svc.store.close()
  rmSync(root, { recursive: true, force: true })
})

describe('notebook file names', () => {
  it('names a file after its title, as Jupyter does, with a free name on a clash', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Gradient descent' })
    const b = await svc.create({ boardId: PROJECT, title: 'Gradient descent' })
    expect(a.path).toBe(join(project, 'notebooks', 'Gradient descent.ipynb'))
    expect(b).toMatchObject({ path: join(project, 'notebooks', 'Gradient descent 2.ipynb'), title: 'Gradient descent 2' })
    const s = await svc.create({ boardId: SCRATCH })
    expect(s.path).toBe(join(userData, 'attachments', 'notebooks', 'Untitled notebook.ipynb'))
  })

  it('makes any title a safe file name', () => {
    expect(fileStem('a/b\\c:d*e?f"g<h>i|j')).toBe('a-b-c-d-e-f-g-h-i-j')
    expect(fileStem('..hidden')).toBe('hidden')
    expect(fileStem('  trailing dots... ')).toBe('trailing dots')
    expect(fileStem('tab\there')).toBe('tab-here')
    expect(fileStem('')).toBe('Untitled notebook')
    expect(fileStem('x'.repeat(300))).toHaveLength(120)
    expect(fileStem('Café 数据 🚀')).toBe('Café 数据 🚀')
  })
})

describe('rename', () => {
  it('renames the file on disk, keeps its cells, and keeps the title as typed', async () => {
    const doc = await svc.create({ boardId: PROJECT, title: 'Draft', cells: [{ cell_type: 'code', source: 'x = 1' }] })
    const old = doc.path
    const renamed = await svc.rename(doc.notebookId, 'Loss: v2 / final')
    expect(renamed.path).toBe(join(project, 'notebooks', 'Loss- v2 - final.ipynb'))
    expect(existsSync(old)).toBe(false)
    expect(read(renamed.path)).toMatchObject({ metadata: { friday: { title: 'Loss: v2 / final', notebookId: doc.notebookId } }, cells: [{ source: ['x = 1'] }] })
    expect(files(join(project, 'notebooks'))).toEqual(['Loss- v2 - final.ipynb'])
    // a relaunch reads the title back as typed, not as the file name
    svc.store.close()
    expect((await start().open(doc.notebookId)).title).toBe('Loss: v2 / final')
  })

  it('refuses a name another file has, and changes nothing', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Alpha' })
    await svc.create({ boardId: PROJECT, title: 'Beta' })
    await expect(svc.rename(a.notebookId, 'Beta')).rejects.toThrow('A notebook named “Beta.ipynb” already exists in this folder.')
    expect((await svc.open(a.notebookId)).title).toBe('Alpha')
    expect(files(join(project, 'notebooks'))).toEqual(['Alpha.ipynb', 'Beta.ipynb'])
  })

  it('renames back (the toast\'s Undo) and changes case only', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Notes' })
    await svc.rename(a.notebookId, 'Results')
    await svc.rename(a.notebookId, 'Notes')
    await svc.rename(a.notebookId, 'notes')
    expect(files(join(project, 'notebooks'))).toEqual(['notes.ipynb'])
    expect(read(join(project, 'notebooks', 'notes.ipynb')).metadata.friday.title).toBe('notes')
  })

  it('saves pending edits before it renames, and a title patch (the agent) renames too', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'One' })
    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'print(2)' }, 'page')
    const doc = await svc.patch(a.notebookId, { op: 'title', title: 'Two' })
    expect(doc.path).toBe(join(project, 'notebooks', 'Two.ipynb'))
    expect(read(doc.path).cells[0].source).toEqual(['print(2)'])
    expect(events.some((e) => e.type === 'doc' && e.doc.title === 'Two')).toBe(true)
  })
})

describe('saving', () => {
  it('saves an edit debounced and atomically, with Saving… then Saved, and leaves no temp file', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Edits' })
    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'a = 1' }, 'page')
    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'a = 2' }, 'page')
    expect(saves(a.notebookId)).toEqual(['saving'])
    await svc.store.settle()
    expect(read(a.path).cells[0].source).toEqual(['a = 2'])
    expect(saves(a.notebookId)).toEqual(['saving', 'saved'])
    expect(files(join(project, 'notebooks'))).toEqual(['Edits.ipynb'])
  })

  it('writes pending changes on quit (flush), and a relaunch reads them', async () => {
    const a = await svc.create({ boardId: SCRATCH, title: 'Quit' })
    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'kept = True' }, 'page')
    svc.flush()
    expect(existsSync(tempPath(a.path))).toBe(false)
    svc.store.close()
    expect((await start().open(a.notebookId)).cells[0].source).toBe('kept = True')
  })

  it('⌘S writes now', async () => {
    const a = await svc.create({ boardId: SCRATCH, title: 'Now' })
    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'now' }, 'page')
    await svc.save(a.notebookId)
    expect(read(a.path).cells[0].source).toEqual(['now'])
  })

  it('recovers a save a crash cut off between its write and its rename', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Crash' })
    const newer = toIpynb({ ...a, cells: [{ ...a.cells[0], source: 'after the crash' }] })
    writeFileSync(tempPath(a.path), JSON.stringify(newer))
    svc.store.close()
    const doc = await start().open(a.notebookId)
    expect(doc.cells[0].source).toBe('after the crash')
    expect(existsSync(tempPath(a.path))).toBe(false)
  })

  it('drops a temp file that is not whole', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Torn' })
    writeFileSync(tempPath(a.path), '{"cells": [')
    svc.store.close()
    expect((await start().open(a.notebookId)).cells).toHaveLength(1)
    expect(existsSync(tempPath(a.path))).toBe(false)
  })
})

describe('outside changes', () => {
  const outside = (path: string, source: string) => {
    const json = read(path)
    json.cells[0].source = [source]
    writeFileSync(path, JSON.stringify(json))
  }

  it('reloads a change from another program (git pull) when nothing is unsaved', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Pulled' })
    const rev = a.rev
    outside(a.path, 'from git')
    svc.store.checkDisk(a.notebookId)
    const doc = await svc.open(a.notebookId)
    expect(doc.cells[0].source).toBe('from git')
    expect(doc.rev).toBeGreaterThan(rev)
    expect(events.some((e) => e.type === 'doc' && e.doc.cells[0].source === 'from git')).toBe(true)
  })

  it('ignores its own saves', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Own' })
    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'mine' }, 'page')
    await svc.store.settle()
    events.length = 0
    svc.store.checkDisk(a.notebookId)
    expect(events).toEqual([])
  })

  it('asks when there are unsaved changes, writes nothing meanwhile, and Reload or Keep mine settles it', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Both' })
    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'mine' }, 'page')
    outside(a.path, 'theirs')
    svc.store.checkDisk(a.notebookId)
    expect(saves(a.notebookId).at(-1)).toBe('changed')
    await new Promise((r) => setTimeout(r, 40))
    expect(read(a.path).cells[0].source).toEqual(['theirs'])
    await svc.save(a.notebookId)
    expect(read(a.path).cells[0].source).toEqual(['mine'])

    await svc.patch(a.notebookId, { op: 'edit', cellId: a.cells[0].id, source: 'mine again' }, 'page')
    outside(a.path, 'theirs again')
    svc.store.checkDisk(a.notebookId)
    expect((await svc.reload(a.notebookId)).cells[0].source).toBe('theirs again')
    await new Promise((r) => setTimeout(r, 40))
    expect(read(a.path).cells[0].source).toEqual(['theirs again'])
  })

  it('says when the file is gone, and ⌘S writes it again', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Gone' })
    unlinkSync(a.path)
    svc.store.checkDisk(a.notebookId)
    expect(saves(a.notebookId).at(-1)).toBe('error')
    await svc.save(a.notebookId)
    expect(existsSync(a.path)).toBe(true)
  })
})

describe('a stable link to the file', () => {
  it('finds a file renamed by hand in its folder, by the notebookId inside it', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Before' })
    svc.store.close()
    renameSync(a.path, join(project, 'notebooks', 'After.ipynb'))
    const doc = await start().open(a.notebookId)
    expect(doc).toMatchObject({ path: join(project, 'notebooks', 'After.ipynb'), title: 'After' })
  })

  it('finds the file by the path the element holds when the index is lost', async () => {
    const a = await svc.create({ boardId: PROJECT, title: 'Indexed' })
    svc.store.close()
    rmSync(join(userData, 'notebook', 'index.json'))
    await expect(start().open(a.notebookId)).rejects.toThrow('no notebook')
    const doc = await start().open(a.notebookId, { boardId: PROJECT, path: a.path })
    expect(doc).toMatchObject({ path: a.path, boardId: PROJECT, title: 'Indexed' })
  })

  it('reads a notebook friday named before files were named after titles', async () => {
    const legacy = fromIpynb({ cells: [], metadata: { friday: { title: 'Gradient descent (numpy)' } } }, { notebookId: 'nbold', boardId: PROJECT, path: join(project, 'notebooks', 'gradient-descent-numpy.ipynb') })
    expect(legacy.title).toBe('Gradient descent (numpy)')
    const scratch = fromIpynb({ cells: [], metadata: { friday: { title: 'Untitled notebook' } } }, { notebookId: 'nbold', boardId: SCRATCH, path: '/x/nbold.ipynb' })
    expect(scratch.title).toBe('Untitled notebook')
  })
})

describe('moving between boards', () => {
  it('moves a scratch notebook pasted on a project board into <project>/notebooks, and never out of a project', async () => {
    const a = await svc.create({ boardId: SCRATCH, title: 'Scratch work', cells: [{ cell_type: 'code', source: 'keep = 1' }] })
    const old = a.path
    const moved = await svc.open(a.notebookId, { boardId: PROJECT, path: old })
    expect(moved).toMatchObject({ boardId: PROJECT, path: join(project, 'notebooks', 'Scratch work.ipynb') })
    expect(existsSync(old)).toBe(false)
    expect(read(moved.path).cells[0].source).toEqual(['keep = 1'])
    // back on a scratch board: the kernel follows, the file stays in the project
    const back = await svc.open(a.notebookId, { boardId: SCRATCH })
    expect(back).toMatchObject({ boardId: SCRATCH, path: join(project, 'notebooks', 'Scratch work.ipynb') })
    svc.store.close()
    expect(await start().open(a.notebookId)).toMatchObject({ boardId: SCRATCH, path: join(project, 'notebooks', 'Scratch work.ipynb') })
  })
})
