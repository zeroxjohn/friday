// The friday-board MCP server's tools: name, title, description, input shape and whether the tool only reads. This file
// is the one list. server.ts registers these with the MCP SDK, so tools/list is the source of truth for every client:
// friday's own Claude and Codex sessions and outside agents (Claude Code, Codex, Cursor) through the stdio shim.
// The work happens in the main process (coordinator/boardTools.ts), through the BoardStore.patch compare-and-set path.
import { z } from 'zod'
import { GraphSpecShape } from '../../shared/graphSpec'
import { MatrixSpecShape } from '../../shared/matrixSpec'
import { pair } from '../../shared/pair'

/** The MCP server name. Claude Code shows the tools as mcp__friday-board__board_read and so on. */
export const BOARD_SERVER = 'friday-board'

const ELEMENT_TYPES = ['rectangle', 'ellipse', 'diamond', 'arrow', 'line', 'freedraw', 'text', 'image', 'file', 'graph', 'matrix', 'web'] as const

const element = z.looseObject({
  id: z.string().min(1).max(128).describe('Element id. An existing id updates that element; a new id creates one.'),
  type: z.enum(ELEMENT_TYPES).optional().describe('Required for a new element.'),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  text: z.string().max(4000).optional().describe('For type text. A ```lang fenced block is code.'),
  code: z.union([z.boolean(), z.string().max(32)]).optional().describe('For type text: true or a language (ts, js, json, css) when the text is code. Code is drawn in monospace and formatted with Prettier first.'),
  fontFamily: z.enum(['normal', 'hand', 'code']).optional().describe('For type text. Default "normal" for your text; code uses "code". "hand" is the person\'s font.'),
  containerId: z.string().max(128).optional().describe('For type text: the id of a rectangle, ellipse or diamond this text is the label of. It wraps to the shape, centres in it, and moves and deletes with it.'),
  points: z.array(pair(z.number())).max(2000).optional().describe('For arrow, line and freedraw: points relative to x, y.'),
  strokeColor: z.string().max(32).optional(),
  backgroundColor: z.string().max(32).optional(),
})

const boardId = z.string().max(40).optional().describe(
  'The board to act on: an id from board_create, project_board_create or board_read. Outside agents only; default is the board open in friday. friday\'s own chats always act on their own board.',
)

export const BOARD_TOOLS = {
  board_read: {
    title: 'Read the board',
    description:
      'Read the board as a compact scene: every element with id, type, label, rounded geometry, its container (parent), ' +
      'and arrow connections, plus geometry facts for freehand marks (gesture, nearby shapes, distance, ink inside, ' +
      'enclosed). A web element (a live page or YouTube video) lists web.url and its title: read the page with WebFetch on that url. Also returns rev, the revision to pass to board_apply_patch. Call it before you change the board.',
    readOnly: true,
    shape: {
      boardId,
      focus: z.array(z.string().max(128)).max(200).optional().describe('Element ids to put first, with distances from them to the shapes around.'),
    },
  },
  board_snapshot: {
    title: 'Look at the board',
    description:
      'See part of the board as a picture: the elements you name in ids (with their labels), or the region x, y, width, ' +
      'height in board units, or else the whole board. Returns one small PNG (at most 800 px on its long side) and the ' +
      'region it shows. Use it to check what you drew: call it once after a new drawing, or when board_apply_patch ' +
      'reports layout problems, not after every edit.',
    readOnly: true,
    shape: {
      boardId,
      ids: z.array(z.string().max(128)).max(200).optional().describe('Element ids to look at, e.g. the ids your last patch put.'),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    },
  },
  board_apply_patch: {
    title: 'Change the board',
    description:
      'Change board elements against a revision (compare-and-set). put: elements to create or update; for an existing id ' +
      'only the fields you give change. del: element ids to delete. If someone changed an element after baseRev, that ' +
      'change is refused and returned under conflicts with the current element: read again and retry. Each call is one ' +
      'undo step for the person. Bound arrow ends are placed at the outlines of their shapes for you. The result has layout: ' +
      'ok, or problems (overlaps, crowding under 40 units, text too close to or over its box edge, arrows over labels or ' +
      'shapes they do not join, stacked arrowheads), each with the ids and a fix. Fix them before you answer.',
    readOnly: false,
    shape: {
      boardId,
      baseRev: z.number().int().min(0).describe('The rev from your last board_read.'),
      put: z.array(element).max(500).default([]),
      del: z.array(z.string().max(128)).max(500).default([]),
      summary: z.string().max(200).optional().describe('A few words for the undo history and the sidebar, e.g. "Added the retry box".'),
    },
  },
  board_layout: {
    title: 'Lay out a diagram',
    description:
      'Draw a diagram plan on the board with friday\'s layout engine: sections, boxes, arrows, groups, notes and concept ' +
      'pictures placed with 40-unit gaps, 24-unit insets and bound arrows, to the right of what is on the board (or of near). ' +
      'You give the plan, not coordinates. In friday\'s drawing step, omit plan to draw the plan the planner made. Returns ' +
      'the rev, the box ids by plan node id (boxes), the region it used and the layout check.',
    readOnly: false,
    shape: {
      boardId,
      plan: z.looseObject({}).optional().describe('A diagram plan (sections, edges, groups). Omit it in friday\'s drawing step.'),
      near: z.string().max(128).optional().describe('An element id to draw to the right of.'),
    },
  },
  board_graph: {
    title: 'Draw a graph',
    description:
      'Put an interactive maths graph on the board, drawn live: functions y = f(x) with their derivative or a tangent, ' +
      'parametric curves, series (a loss curve over steps), labelled points (draggable, or held on a curve), lines and ' +
      'dashed asymptotes, vectors, gradient fields with level curves, gradient-descent paths from a draggable start, and ' +
      'sliders for named parameters (a learning rate, a temperature). Expressions are maths text in x (t for parametric, ' +
      'x and y for fields) and the slider names, e.g. "e^x", "1 / (1 + e^-x)", "relu(x)", "a*x^2 + b"; labels are TeX. ' +
      'Use it whenever an answer has a function, a curve or a loss. The person double-clicks it to pan, zoom, drag and slide. ' +
      'Pass id to change a graph that is on the board (the person\'s slider values are kept). Returns its id, the rev and ' +
      'the layout check; a spec with problems returns each problem with its path, to fix and call again.',
    readOnly: false,
    shape: {
      boardId,
      spec: GraphSpecShape.describe('The graph: ranges, plots, points, lines, vectors, fields, descents and sliders.'),
      id: z.string().max(128).optional().describe('A graph on the board to change. Leave it out to draw a new one.'),
      near: z.string().max(128).optional().describe('An element id to draw to the right of.'),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().min(160).max(2000).optional().describe('Default 480.'),
      height: z.number().min(120).max(2000).optional().describe('Default 360, plus a row per slider and for the title.'),
    },
  },
  board_matrix: {
    title: 'Draw a matrix',
    description:
      'Put a matrix on the board as a heatmap: a grid of numbers with a colour scale, row and column labels and the value ' +
      'under the pointer. For weight matrices (diverging: red below 0, blue above), attention scores and confusion matrices ' +
      '(sequential: white to blue). A loss curve is not a matrix: draw it with board_graph as a series. Pass id to change ' +
      'one that is on the board. Returns its id, the rev and the layout check; a spec with problems returns each problem.',
    readOnly: false,
    shape: {
      boardId,
      spec: MatrixSpecShape.describe('The matrix: values[row][col], labels, the scale.'),
      id: z.string().max(128).optional().describe('A matrix on the board to change. Leave it out to draw a new one.'),
      near: z.string().max(128).optional().describe('An element id to draw to the right of.'),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().min(120).max(2000).optional(),
      height: z.number().min(120).max(2000).optional(),
    },
  },
  board_add_note: {
    title: 'Add a note',
    description:
      'Put a short text note on the board, next to an element (near) or at a point. The note links back to this tool ' +
      'call, so the person can see who wrote it and why.',
    readOnly: false,
    shape: {
      boardId,
      text: z.string().min(1).max(2000),
      near: z.string().max(128).optional().describe('Element id to place the note next to (to its right, or below when there is no room).'),
      x: z.number().optional(),
      y: z.number().optional(),
      code: z.object({
        path: z.string().min(1).max(1024).describe('A file, relative to your working folder (the repo root).'),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
        symbol: z.string().max(200).optional().describe('e.g. "QueueConsumer.retry"'),
      }).optional().describe('In a project board: the code this note is about. The note links to it, at the commit your work ends at.'),
    },
  },
  board_image: {
    title: 'See an image',
    description:
      'See the picture of an image element. board_read lists image elements with image.fileId; pass that fileId here. ' +
      'Returns the image, at most 2000 px on its long side, so you can read what it shows.',
    readOnly: true,
    shape: {
      fileId: z.string().regex(/^[0-9a-f]{64}$/).describe('An image element\'s image.fileId from board_read.'),
    },
  },
  board_file: {
    title: 'Read a file',
    description:
      'Read the text of a file card (a Word, PowerPoint, Excel or PDF file on the board). board_read lists file elements ' +
      'with file.fileId; pass it here. A deck comes as "## Slide N: title", its text, then "Notes:"; a workbook as ' +
      '"## Sheet: name" and tab-separated rows; a PDF as "## Page N". Long files come a page at a time: the first line ' +
      'gives the offset of the next page. With pages, it returns those pages as pictures instead.',
    readOnly: true,
    shape: {
      fileId: z.string().regex(/^[0-9a-f]{64}$/).describe('A file element\'s file.fileId from board_read.'),
      offset: z.number().int().min(0).optional().describe('Character offset to read from, from the last page\'s first line. Default 0.'),
      limit: z.number().int().min(1000).max(50000).optional().describe('Characters to read. Default 20000.'),
      pages: z.array(z.number().int().min(1)).min(1).max(3).optional().describe('Instead of text: these pages (or slides) as images, 1 to 3 of them, at most 1024 px long. Use it to see a layout, a chart or a scanned page.'),
    },
  },
  board_add_files: {
    title: 'Add files',
    description:
      'Put files from this Mac on the board, as the person does by dropping them on it or with Insert Image or File…: ' +
      'a PDF, Word, PowerPoint or Excel file becomes a file card with its page previews, an image an image element, and ' +
      'a Jupyter notebook (.ipynb) a notebook card that runs on the board\'s kernel. Use it whenever the person asks to ' +
      'open, show, add or put files on the board, never an outside viewer. paths: absolute, or relative to the board\'s ' +
      'project folder. The files go in one row: at x, y (its top-left), else to the right of near, else at the centre ' +
      'of the person\'s view, moved to the nearest free space. Only readable regular files up to 200 MB, of those types, ' +
      'are added. One undo step. Returns rev, added (each path with its element id and type: read a file card with ' +
      'board_file) and skipped (each path with the reason).',
    readOnly: false,
    shape: {
      boardId,
      paths: z.array(z.string().min(1).max(4096)).min(1).max(20).describe('The files, e.g. ["/Users/me/papers/chapter23.pdf", "notes/summary.pdf"].'),
      near: z.string().max(128).optional().describe('An element id to put the row to the right of.'),
      x: z.number().optional(),
      y: z.number().optional(),
    },
  },
  notebook_create: {
    title: 'Make a notebook',
    description:
      'Put a Jupyter notebook on the board: a card of cells that run Python on the board\'s own kernel (numpy, pandas and ' +
      'matplotlib are installed; %pip install adds more). Use it when the person asks to see code, an algorithm or a numeric ' +
      'example run. Give small cells, each a few lines: imports, the data, the algorithm, a plot. With run true, every code ' +
      'cell runs once in order and the result has each cell\'s outputs as text (a plot shows as "[image/png 640×480]"). A ' +
      'cell that deletes files, uses sudo or force-pushes is not run: it stays in the notebook for the person. Returns ' +
      'notebookId, the board element id and the cell ids.',
    readOnly: false,
    shape: {
      boardId,
      title: z.string().min(1).max(120).describe('A few words, e.g. "Gradient descent in numpy".'),
      cells: z.array(z.object({
        type: z.enum(['code', 'markdown']).optional().describe('Default code.'),
        source: z.string().max(20000).describe('Python for a code cell, Markdown for a markdown cell.'),
      })).max(40).optional().describe('The cells in order. Default: one empty code cell.'),
      near: z.string().max(128).optional().describe('An element id to put the notebook to the right of. Default: right of the board.'),
      run: z.boolean().optional().describe('Run every code cell once, in order, so the outputs show. Default false.'),
    },
  },
  notebook_add_cell: {
    title: 'Add a notebook cell',
    description: 'Add a cell to a notebook, after the cell after names or at the end. It is not run: call notebook_run. Returns the cell id.',
    readOnly: false,
    shape: {
      boardId,
      notebookId: z.string().min(1).max(128),
      source: z.string().max(20000),
      type: z.enum(['code', 'markdown']).optional().describe('Default code.'),
      after: z.string().max(128).optional().describe('A cell id to add the cell after. Default: at the end.'),
    },
  },
  notebook_edit: {
    title: 'Edit a notebook cell',
    description:
      'Replace the source of one cell, or with startLine and endLine only those lines (1-based, inclusive), so an edit to a ' +
      'selection the person asked about changes nothing else. The person sees the edit as a diff in the cell and can undo ' +
      'it. Its old outputs stay until it runs again: call notebook_run.',
    readOnly: false,
    shape: {
      boardId,
      notebookId: z.string().min(1).max(128),
      cellId: z.string().min(1).max(128),
      source: z.string().max(20000).describe('The new code: for the whole cell, or for the lines startLine to endLine.'),
      startLine: z.number().int().min(1).optional().describe('The first line to replace. Default: replace the whole cell.'),
      endLine: z.number().int().min(0).optional().describe('The last line to replace (inclusive). Default: startLine. startLine - 1 inserts before startLine.'),
    },
  },
  notebook_run: {
    title: 'Run notebook cells',
    description:
      'Run one code cell, or every code cell in order, on the board\'s kernel, the way the person runs it. Variables carry ' +
      'over between cells and runs. Returns each cell\'s outputs as text: printed text, results, "[image/png 640×480]" for ' +
      'a plot, and for an error its name, message and last traceback line. A run of all cells stops at the first error. A ' +
      'cell that deletes files, uses sudo or force-pushes is refused with the reason: say so, the person can run it.',
    readOnly: false,
    shape: {
      boardId,
      notebookId: z.string().min(1).max(128),
      cellId: z.string().max(128).optional().describe('The cell to run. Default: every code cell, in order.'),
    },
  },
  notebook_read: {
    title: 'Read a notebook',
    description: 'Read a notebook: its title and each cell with id, type, source and outputs as text. board_read lists notebooks with their notebookId.',
    readOnly: true,
    shape: {
      boardId,
      notebookId: z.string().min(1).max(128),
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
  board_create: {
    title: 'Create a board',
    description:
      'Create a new empty board in friday\'s library, with no project. It is not opened in friday: pass the returned id as ' +
      'boardId to board_read, board_apply_patch and board_add_note. Only outside agents have this tool.',
    readOnly: false,
    outsideOnly: true,
    shape: {
      title: z.string().max(800).optional().describe('The board\'s name. Default: Untitled.'),
    },
  },
  project_board_create: {
    title: 'Create a project board',
    description:
      'Create a new board in the project for a folder on this machine, the same as "New project board…" in friday. The project ' +
      'is made the first time a folder is used and found again after that. Returns the board and the project. It is not ' +
      'opened in friday: pass the returned board id as boardId to the other tools. Only outside agents have this tool.',
    readOnly: false,
    outsideOnly: true,
    shape: {
      path: z.string().min(1).max(4096).describe('The absolute path of an existing folder, e.g. a git checkout. The path is not created.'),
      title: z.string().max(800).optional().describe('The board\'s name. Default: the folder\'s name.'),
    },
  },
  draw: {
    title: 'Draw a diagram',
    description:
      'Hand diagram work to friday\'s drawing steps: a planner plans it, a drawer lays it out with friday\'s layout engine and ' +
      'adds the details, and a fixer fixes what the layout check flags (at most 2 rounds). Use it for anything over about 3 ' +
      'shapes and for every explainer. It returns when the drawing is on the board: the boxes, the region and the layout ' +
      'check. Only friday\'s own coordinator sessions have this tool.',
    readOnly: false,
    sessionOnly: true,
    shape: {
      request: z.string().min(1).max(20000).describe('Everything the planner needs: what to draw, for whom, the facts it must show. For a computation on the person\'s data: the real values you computed from it, the true shapes and the source.'),
      title: z.string().min(1).max(80).optional().describe('A few words for the steps in the agent card.'),
      elementIds: z.array(z.string().max(128)).max(100).optional().describe('Shapes the drawing is about: it goes to the right of the first.'),
    },
  },
  plan_submit: {
    title: 'Submit the plan',
    description:
      'The planner\'s answer: the diagram plan, checked against the plan schema. Returns ok, or the problems to fix. Only ' +
      'friday\'s planner step has this tool.',
    readOnly: false,
    sessionOnly: true,
    shape: { plan: z.looseObject({}).describe('The diagram plan: sections, edges, groups.') },
  },
  delegate: {
    title: 'Start a subagent',
    description:
      'In a project board: start a subagent on a task, in its own session. isolation "worktree" (the default) gives it a ' +
      'git worktree of its own on a new branch, made from the HEAD of the project checkout, where it may edit files; the ' +
      'person reviews the change and merges it or opens a PR. isolation "shared" lets it read the project folder only. ' +
      'It starts with only the task you give, not this chat, so say everything it needs. Returns at once; the subagent ' +
      'works on after your turn ends. Only friday\'s own coordinator sessions have this tool.',
    readOnly: false,
    sessionOnly: true,
    shape: {
      task: z.string().min(1).max(20000).describe('Everything the subagent needs: what to change, where, and how to check it.'),
      title: z.string().min(1).max(120).describe('A few words; it names the branch, e.g. "Implement backoff" → friday/implement-backoff.'),
      isolation: z.enum(['worktree', 'shared']).optional(),
      elementIds: z.array(z.string().max(128)).max(100).optional().describe('Board elements the task is about; they are linked to the run.'),
      model: z.string().max(100).optional(),
    },
  },
} as const

export type BoardToolName = keyof typeof BOARD_TOOLS
/** The tools that make a board: they act on no board, so a call needs none. */
export const CREATE_TOOLS = ['board_create', 'project_board_create'] as const satisfies readonly BoardToolName[]
export const isCreateTool = (n: BoardToolName): n is (typeof CREATE_TOOLS)[number] => (CREATE_TOOLS as readonly string[]).includes(n)
export const BOARD_TOOL_NAMES = Object.keys(BOARD_TOOLS) as BoardToolName[]

/**
 * A tool name as any client spells it, to the bare name: "board_read", "mcp__friday-board__board_read" (Claude),
 * "friday-board.board_read" or "friday-board/board_read" (Codex), and the legacy server name "friday" in the same
 * forms. Null for any other tool.
 */
export function boardToolName(name: string): BoardToolName | null {
  const bare = name.replace(/^mcp__?friday(?:-board)?__?/, '').replace(/^friday(?:-board)?[./]/, '')
  return (BOARD_TOOL_NAMES as string[]).includes(bare) ? (bare as BoardToolName) : null
}

/** Display names for the chat: board_read to board.read. */
export const boardToolLabel = (n: BoardToolName) => (n === 'link' ? 'link' : n.replace('_', '.'))
