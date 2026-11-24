// The folder a board's agent session runs in. Claude Code reads files in its cwd without asking, so the cwd must never
// hold friday's own data: friday.db and board-mcp.json (the MCP token) live in userData, and the agent gets a folder
// of its own below it instead. t3code does the same for threads without a project (~/.t3/scratch, one folder per
// thread; ManagedProjectFolders.ts).
//
// A project board runs in its project's folder instead (docs/project-boards.md §4.1): the coordinator reads the code
// there, and loads the settings the project allows (user, project and local: John, 2026-11-24). It never edits there;
// a writing subagent gets a worktree of its own (projects/worktrees.ts).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Projects, SettingSource } from '../projects/projects'

/** A board's id names a folder, so it must be one plain path segment. newBoardId() already makes such ids. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/

/** Where a board's coordinator runs, and what it may load there. */
export interface SessionPlace {
  mode: 'scratch' | 'project'
  cwd: string
  /** Claude Code settingSources: none for a scratch folder, the project's choice for a project. */
  settingSources: SettingSource[]
  /** Folders outside cwd that the project also covers (project_folders). */
  additionalDirectories: string[]
  projectId: string | null
  projectTitle: string | null
  /** The project folder is gone: no session may start until it is relinked. */
  missing: boolean
}

/**
 * Where the agent session of `board` runs. A board with no project gets `<userData>/scratch/<boardId>`, made on first
 * use. A board with a project gets the project's folder. This is the one place that decides.
 */
export function resolveSessionPlace(board: { id: string; projectId?: string | null }, userData: string, projects?: Projects): SessionPlace {
  if (!SAFE_ID.test(board.id)) throw new Error('friday: a board id cannot name a folder: ' + JSON.stringify(board.id))
  const row = board.projectId && projects ? projects.row(board.projectId) : null
  if (row && projects) {
    const p = projects.check(row)
    return {
      mode: 'project', cwd: p.root_path, settingSources: projects.settings(p).settingSources, additionalDirectories: projects.folders(p.id),
      projectId: p.id, projectTitle: p.title, missing: p.missing_at !== null,
    }
  }
  const dir = join(userData, 'scratch', board.id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return { mode: 'scratch', cwd: dir, settingSources: [], additionalDirectories: [], projectId: null, projectTitle: null, missing: false }
}

export function resolveSessionCwd(board: { id: string; projectId?: string | null }, userData: string, projects?: Projects): string {
  return resolveSessionPlace(board, userData, projects).cwd
}
