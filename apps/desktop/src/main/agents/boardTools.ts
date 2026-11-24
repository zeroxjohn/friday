// The board tools every harness gets. Defined once here (name, description, input shape); the Claude adapter registers
// them in-process with the Agent SDK's tool()/createSdkMcpServer(), and the Codex adapter serves the same definitions
// from a local MCP endpoint (mcpHttp.ts), which is how t3code gives Codex its own tools (CodexAdapterV2.ts:1715-1750,
// mcp_servers.<name> = { url, http_headers } in thread config). The work happens in the main process
// (coordinator/boardTools.ts), through the same boards.patch compare-and-set path the page uses.
import { z } from 'zod'

/** The MCP server name. Claude Code shows the tools as mcp__friday__board_read and so on. */
export const BOARD_SERVER = 'friday'

const ELEMENT_TYPES = ['rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text'] as const

const element = z.looseObject({
  id: z.string().min(1).max(128).describe('Element id. An existing id updates that element; a new id creates one.'),
  type: z.enum(ELEMENT_TYPES).optional().describe('Required for a new element.'),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  text: z.string().max(4000).optional().describe('For type text.'),
  points: z.array(z.tuple([z.number(), z.number()])).max(2000).optional().describe('For arrow, line and freedraw: points relative to x, y.'),
  strokeColor: z.string().max(32).optional(),
  backgroundColor: z.string().max(32).optional(),
})

export const BOARD_TOOLS = {
  board_read: {
    title: 'Read the board',
    description:
      'Read the board as a compact scene: every element with id, type, label, rounded geometry, its container (parent), ' +
      'and arrow connections, plus geometry facts for freehand marks (gesture, nearby shapes, distance, ink inside, ' +
      'enclosed). Also returns rev, the revision to pass to board_apply_patch. Call it before you change the board.',
    readOnly: true,
    shape: {
      focus: z.array(z.string().max(128)).max(200).optional().describe('Element ids to put first, with distances from them to the shapes around.'),
    },
  },
  board_apply_patch: {
    title: 'Change the board',
    description:
      'Change board elements against a revision (compare-and-set). put: elements to create or update; for an existing id ' +
      'only the fields you give change. del: element ids to delete. If someone changed an element after baseRev, that ' +
      'change is refused and returned under conflicts with the current element: read again and retry. Each call is one ' +
      'undo step for the person.',
    readOnly: false,
    shape: {
      baseRev: z.number().int().min(0).describe('The rev from your last board_read.'),
      put: z.array(element).max(500).default([]),
      del: z.array(z.string().max(128)).max(500).default([]),
      summary: z.string().max(200).optional().describe('A few words for the undo history and the sidebar, e.g. "Added the retry box".'),
    },
  },
  board_add_note: {
    title: 'Add a note',
    description:
      'Put a short text note on the board, next to an element (near) or at a point. The note links back to this tool ' +
      'call, so the person can see who wrote it and why.',
    readOnly: false,
    shape: {
      text: z.string().min(1).max(2000),
      near: z.string().max(128).optional().describe('Element id to place the note next to (to its right, or below when there is no room).'),
      x: z.number().optional(),
      y: z.number().optional(),
    },
  },
  link: {
    title: 'Point at elements',
    description:
      'Link your reply to board elements. When the person hovers your message, these elements are highlighted. Use it ' +
      'whenever your answer is about specific shapes.',
    readOnly: false,
    shape: {
      elementIds: z.array(z.string().max(128)).min(1).max(100),
      role: z.enum(['mentions', 'about']).optional(),
    },
  },
} as const

export type BoardToolName = keyof typeof BOARD_TOOLS
export const BOARD_TOOL_NAMES = Object.keys(BOARD_TOOLS) as BoardToolName[]

/** "mcp__friday__board_read" (Claude), "friday.board_read" or "board_read" (Codex) to "board_read"; null for any other tool. */
export function boardToolName(name: string): BoardToolName | null {
  const bare = name.replace(/^mcp__friday__/, '').replace(/^friday[./]/, '')
  return (BOARD_TOOL_NAMES as string[]).includes(bare) ? (bare as BoardToolName) : null
}

/** Display names for the chat: board_read to board.read. */
export const boardToolLabel = (n: BoardToolName) => (n === 'link' ? 'link' : n.replace('_', '.'))
