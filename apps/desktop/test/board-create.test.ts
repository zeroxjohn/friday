// The tools that make a board, board_create and project_board_create, and the boardId an outside agent passes to act on it.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { createProjectBoard, runCreateTool } from '../src/main/projects/createBoard'
import { Projects } from '../src/main/projects/projects'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function library() {
  const root = mkdtempSync(join(tmpdir(), 'friday-create-'))
  dirs.push(root)
  const boards = new BoardStore(join(root, 'friday.db'))
  const projects = new Projects(() => boards.db)
  return { root, boards, projects, run: (name: string, args: Record<string, unknown>) => runCreateTool({ boards, projects }, name as never, args) }
}

describe('board_create', () => {
  it('makes an empty board with no project, named by the caller or Untitled', async () => {
    const t = library()
    const named = await t.run('board_create', { title: '  A  queue\n design ' })
    expect(named.isError).toBe(false)
    const { board } = JSON.parse(named.text) as { board: { id: string; title: string; rev: number; projectId: string | null } }
    expect(board).toMatchObject({ title: 'A queue design', rev: 0, projectId: null })
    expect(t.boards.get(board.id)).toMatchObject({ elementCount: 0, projectId: null })
    expect(JSON.parse((await t.run('board_create', {})).text).board.title).toBe('Untitled')
    expect(t.projects.rows()).toEqual([])
  })
})

describe('project_board_create', () => {
  it('makes the project for a folder once, and a board in it each time, the same as New project board…', async () => {
    const t = library()
    const dir = join(t.root, 'shop')
    mkdirSync(dir)
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    writeFileSync(join(dir, 'a.txt'), 'x')
    const one = JSON.parse((await t.run('project_board_create', { path: dir })).text) as { board: { id: string; title: string; projectId: string }; project: { id: string; rootPath: string; git: boolean; branch: string } }
    expect(one.board).toMatchObject({ title: 'shop', projectId: one.project.id })
    expect(one.project).toMatchObject({ git: true, branch: 'main' })
    const two = JSON.parse((await t.run('project_board_create', { path: dir, title: 'Second' })).text) as typeof one
    expect(two.project.id).toBe(one.project.id)
    expect(two.board).toMatchObject({ title: 'Second', projectId: one.project.id })
    expect(t.projects.rows()).toHaveLength(1)
    expect(t.boards.get(one.board.id)?.activity).toBe('Project board in ' + one.project.rootPath)

    // the page's handler runs the same function
    const viaPage = await createProjectBoard({ boards: t.boards, projects: t.projects }, { path: dir })
    expect(viaPage.project.id).toBe(one.project.id)
    expect(viaPage.board.activity).toBe(t.boards.get(one.board.id)?.activity)
  })

  it('refuses a relative path, a missing folder and a file, and makes nothing', async () => {
    const t = library()
    writeFileSync(join(t.root, 'file.txt'), 'x')
    for (const path of ['shop', '', join(t.root, 'missing'), join(t.root, 'file.txt')]) {
      const r = await t.run('project_board_create', { path })
      expect(r.isError).toBe(true)
    }
    expect(t.boards.list().boards).toEqual([])
    expect(t.projects.rows()).toEqual([])
  })
})
