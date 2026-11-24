// The projects bridge (bridge v7): project boards, the folder picker, relink, and Merge / Open PR / Discard for a
// worktree. Every handler goes through ipc.ts: sender and origin checked, then the input validated.
import type { BoardSummary, ProjectSummary, RelinkResult } from '../../bridge/types'
import { CHANNELS } from '../../bridge/channels.mjs'
import type { BoardStore } from '../boards/store'
import { MAX_TITLE } from '../boards/store'
import { any, handle } from '../ipc'
import type { Projects } from './projects'
import type { WorktreeManager } from './worktrees'

const J = CHANNELS.projects
const obj = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a)
const isId = (a: unknown): a is string => typeof a === 'string' && /^[0-9a-z]{1,40}$/.test(a)
const isPath = (a: unknown): a is string => typeof a === 'string' && a.length > 0 && a.length <= 4096 && a.startsWith('/') && !a.includes('\0')
const isCreate = (a: unknown): a is { path: string; title?: string } =>
  obj(a) && isPath(a.path) && (a.title === undefined || (typeof a.title === 'string' && a.title.length <= MAX_TITLE * 4))
const isRelink = (a: unknown): a is { projectId: string; path?: string; confirm?: boolean } =>
  obj(a) && isId(a.projectId) && (a.path === undefined || isPath(a.path)) && (a.confirm === undefined || typeof a.confirm === 'boolean')
const isList = (a: unknown): a is { projectId: string; all?: boolean } => obj(a) && isId(a.projectId) && (a.all === undefined || typeof a.all === 'boolean')

export interface ProjectsIpcDeps {
  boards: () => BoardStore
  projects: () => Projects
  worktrees: () => WorktreeManager
  /** The native folder dialog. */
  pickFolder: (o: { title: string; defaultPath?: string }) => Promise<string | null>
  /** Tell the page: projects changed. */
  changed: () => void
}

export function registerProjects(d: ProjectsIpcDeps) {
  const summary = async (id: string): Promise<ProjectSummary> => {
    const row = d.projects().row(id)
    if (!row) throw new Error('no such project: ' + id)
    return d.projects().summary(row)
  }

  handle(J.list, any, () => d.projects().summaries())
  handle(J.pickFolder, any, () => d.pickFolder({ title: 'Choose a project folder' }))
  handle(J.createBoard, isCreate, async (a): Promise<{ board: BoardSummary; project: ProjectSummary }> => {
    const project = await d.projects().ensure(a.path)
    const board = d.boards().create({ title: a.title ?? project.title, projectId: project.id, activity: 'Project board in ' + project.root_path })
    d.changed()
    return { board, project: await d.projects().summary(project) }
  })
  handle(J.check, isId, async (id) => {
    const s = await summary(id)
    d.changed()
    return s
  })
  handle(J.relink, isRelink, async (a): Promise<RelinkResult> => {
    const before = d.projects().row(a.projectId)
    if (!before) return { ok: false, reason: 'not-found', message: 'That project is gone.' }
    const path = a.path ?? (await d.pickFolder({ title: 'Where is “' + before.title + '” now?' }))
    if (!path) return { ok: false, reason: 'cancelled', message: 'No folder was chosen.' }
    const r = await d.projects().relink(a.projectId, path, a.confirm === true)
    if (!r.ok) return r
    const row = 'row' in r ? r.row : d.projects().row(a.projectId)!
    const repaired = await d.worktrees().repair(row, before.root_path)
    d.changed()
    return { ok: true, project: await d.projects().summary(row), repaired }
  })
  handle(J.detach, isId, (boardId) => {
    const running = d.boards().db.prepare("SELECT 1 FROM runs WHERE board_id = ? AND status IN ('queued', 'running') LIMIT 1").get(boardId)
    if (running) throw new Error('An agent is working on this board. Stop it first.')
    d.projects().setBoard(boardId, null)
    d.changed()
    return d.boards().get(boardId)
  })
  handle(J.worktrees, isList, (a) => d.worktrees().list(a.projectId, a.all === true))
  handle(J.merge, isId, (id) => d.worktrees().merge(id))
  handle(J.openPr, isId, (id) => d.worktrees().openPr(id))
  handle(J.discard, isId, (id) => d.worktrees().discard(id))
  handle(J.dryRun, isId, (id) => d.worktrees().dryRun(id))
  handle(J.undoMerge, isId, (id) => d.worktrees().undoMerge(id))
  handle(J.storage, any, () => d.worktrees().storage())
  handle(J.cleanUp, any, async () => ({ removed: (await d.worktrees().sweep()).removed.length }))
}
