// The folder a board's agent session runs in. Claude Code reads files in its cwd without asking, so the cwd must never
// hold friday's own data: friday.db and board-mcp.json (the MCP token) live in userData, and the agent gets a folder
// of its own below it instead. t3code does the same for threads without a project (~/.t3/scratch, one folder per
// thread; ManagedProjectFolders.ts).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** A board's id names a folder, so it must be one plain path segment. newBoardId() already makes such ids. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/

/**
 * Where the agent session of `board` runs. A board with no project gets `<userData>/scratch/<boardId>`, made on first
 * use. A board with a project will get the project's folder here: this is the one place that decides.
 */
export function resolveSessionCwd(board: { id: string }, userData: string): string {
  if (!SAFE_ID.test(board.id)) throw new Error('friday: a board id cannot name a folder: ' + JSON.stringify(board.id))
  const dir = join(userData, 'scratch', board.id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}
