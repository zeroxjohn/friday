// New boards, from the page ("New project board…") and from an outside agent (the board_create and project_board_create
// MCP tools): one code path, so both make the same board, the same project row and the same activity line.
import type { BoardSummary, ProjectSummary } from '../../bridge/types'
import type { BoardStore } from '../boards/store'
import type { ToolResult } from '../coordinator/boardTools'
import type { BoardToolName } from '../mcp/tools'
import type { Projects } from './projects'

/** A folder path as the page and the MCP tools take it: absolute, no NUL, at most 4096 characters. */
export const isFolderPath = (a: unknown): a is string => typeof a === 'string' && a.length > 0 && a.length <= 4096 && a.startsWith('/') && !a.includes('\0')

/** A board in the project for the folder at path (made on first use, found again on the next). Throws when the folder is not one. */
export async function createProjectBoard(
  d: { boards: BoardStore; projects: Projects },
  a: { path: string; title?: string },
): Promise<{ board: BoardSummary; project: ProjectSummary }> {
  const project = await d.projects.ensure(a.path)
  const board = d.boards.create({ title: a.title ?? project.title, projectId: project.id, activity: 'Project board in ' + project.root_path })
  return { board, project: await d.projects.summary(project) }
}

/**
 * The MCP tools board_create and project_board_create (mcp/tools.ts), for an outside agent. The answer names the board by
 * id: the agent passes it as boardId to the tools that read and change a board. The board is not opened in friday, so
 * the person's open board stays where it is.
 */
export async function runCreateTool(d: { boards: BoardStore; projects: Projects }, name: BoardToolName, args: Record<string, unknown>): Promise<ToolResult> {
  const title = typeof args.title === 'string' ? args.title : undefined
  const brief = (b: BoardSummary) => ({ id: b.id, title: b.title, rev: b.rev, projectId: b.projectId })
  try {
    if (name === 'board_create') return { text: JSON.stringify({ board: brief(d.boards.create({ title, activity: 'Created by an agent' })) }), isError: false }
    if (name !== 'project_board_create') return { text: 'friday: not a board-creating tool: ' + name, isError: true }
    if (!isFolderPath(args.path)) return { text: 'friday: path must be the absolute path of a folder.', isError: true }
    const { board, project } = await createProjectBoard(d, { path: args.path, title })
    return { text: JSON.stringify({ board: brief(board), project: { id: project.id, title: project.title, rootPath: project.rootPath, git: project.git, branch: project.branch, repoKey: project.repoKey } }), isError: false }
  } catch (err) {
    return { text: 'friday: ' + (err instanceof Error ? err.message : String(err)), isError: true }
  }
}
