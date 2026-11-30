// The board tools' work, in the main process: the same BoardStore.patch compare-and-set path the page uses
// (docs/board-model.md §5.3), so an agent's edit merges per element like a second person's and lands in the scene log.
// The agent's tool call is recorded (tool_calls.scene_rev) and a link is written from it to what it made, so the note it
// adds on the board points back at the run that wrote it (docs/board-model.md §1, steps 4 and 5). A call from an outside
// agent (Claude Code, Codex or Cursor through the friday-board MCP server) has no run: it edits the board the same way and
// records no tool call or link.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { keysBetween } from '../../shared/zorder'
import type { ElementPut, SceneEvent } from '../../bridge/types'
import type { BoardStore } from '../boards/store'
import { BOARD_TOOLS, boardToolName, type BoardToolName } from '../mcp/tools'
import { codeOf, formatCode } from './codeText'
import { placeArrows } from './arrows'
import { FIXES, lintLayout } from './lint'
import { anchorOf, getElement, newElementId, normalizeElement, readScene, setTextSize } from './elements'
import { compactScene } from './scene'
import { layoutPlan } from '../diagram/layout'
import { parsePlan, type DiagramPlan } from '../diagram/plan'
import { afterRound } from '../diagram/rounds'
import { graphSize, parseGraphSpec, type GraphSpec } from '../../shared/graphSpec'
import { matrixSize, parseMatrixSpec, type MatrixSpec } from '../../shared/matrixSpec'
import { isWebUrl } from '../../shared/webEmbed'
import type { CoordinatorStore } from './store'
import type { NotebookApi } from '../notebook/api'
import { checkAgentCode } from '../notebook/guard'
import type { NbCell, NbOutput, NotebookAskScope, NotebookDoc } from '../../shared/notebook'
import { checkLocalFile, isNotebookPath, type LocalFile } from '../files/localFile'
import { placeRow, rowAt, rowSize, type Box } from './place'

type El = Record<string, unknown>

/** runId and toolCallId are null for an outside agent's call: no friday session made it. */
export interface ToolContext {
  boardId: string; runId: string | null; toolCallId: string | null; messageId: string | null
  /**
   * A project board's code, as this session sees it: dir is its folder (a worktree for a writer), commit the commit a
   * code ref points at (null for a writer: its run's end_sha is filled in when it ends).
   */
  code?: { projectId: string; dir: string; repoPath: string; commit: string | null; runId: string | null }
  /** The plan friday's planner step made, for board_layout called without one (the drawing step). */
  plan?: unknown
  /** Where board_layout draws when the call names no near: the first shape the drawing is about. */
  near?: string | null
  /** A drawing step's role: the drawer leaves layout problems to the fixer; the fixer is on round n of cap. */
  stage?: { role: 'drawer' } | { role: 'fixer'; round: number; cap: number }
}

/** A board tool's answer, as MCP text content, and images for the tools that show one. */
export interface ToolResult { text: string; isError: boolean; images?: { data: string; mimeType: string }[] }

/** A region of the board, in canvas units, drawn to a PNG of at most maxSide pixels on its long side. */
export interface SnapshotRequest { elements: El[]; x: number; y: number; width: number; height: number; scale: number }
/** The page draws it (renderer/boards/snapshot.ts): base64 PNG bytes, or null when friday has no window to draw in. */
export type Snapshotter = (r: SnapshotRequest) => Promise<string | null>

/** The snapshot's long side, in pixels: about 850 image tokens at most, so one look stays cheap. */
export const SNAPSHOT_MAX_SIDE = 800
/** Room around what was asked for, in canvas units, so the outlines and arrowheads at the edge show. */
const SNAPSHOT_PAD = 40

/** What board_add_files needs from main (index.ts): the board's project folder, the person's view and the page's import. */
export interface FileImporter {
  projectDir(boardId: string): string | null
  /** The centre of the person's view in board units, when this board is the one open in friday; else null. */
  view(boardId: string): Promise<[number, number] | null>
  /**
   * The file read in the way a drop reads it (renderer/boards/agentImport.ts): stored, previewed and checked for its
   * type. card: the fields of the element that shows it, its type, width and height included. error: why not.
   */
  read(file: LocalFile): Promise<{ card: El } | { error: string }>
}

export interface ToolOutcome extends ToolResult {
  sceneRev: number | null
  /** The element ids a patch put, so a drawing step knows what it drew. */
  putIds?: string[]
}

const obj = (a: unknown): Record<string, unknown> => (a && typeof a === 'object' ? (a as Record<string, unknown>) : {})
const str = (a: unknown) => (typeof a === 'string' ? a : '')
const list = (a: unknown): unknown[] => (Array.isArray(a) ? a : [])
const fail = (text: string, rev: number | null = null): ToolOutcome => ({ text, isError: true, sceneRev: rev })

/** The notebook service, set once main starts it (index.ts). Until then the notebook tools say notebooks are off. */
let notebooks: NotebookApi | null = null
export const setNotebookApi = (api: NotebookApi | null) => { notebooks = api }
const NO_NOTEBOOKS = 'Notebooks are not available in this friday.'

/** The notebook text the person asked about, read from the notebook itself; empty when the notebook is gone. */
export async function notebookAskContext(boardId: string, scope: NotebookAskScope): Promise<string> {
  const doc = await notebooks?.open(scope.notebookId).catch(() => null)
  return doc && doc.boardId === boardId ? notebookAskText(doc, scope) : ''
}

const SOURCE_MAX = 12000
const numbered = (source: string, from = 1, to = Infinity) => {
  const all = source.split('\n')
  const text = all.slice(from - 1, Math.min(to, all.length)).map((l, i) => String(from + i).padStart(3) + ' | ' + l).join('\n')
  return text.length > SOURCE_MAX ? text.slice(0, SOURCE_MAX) + '\n… (' + (text.length - SOURCE_MAX) + ' more characters)' : text
}

/**
 * The notebook part of a turn's context: the notebook, each picked cell's place, the picked text (code lines with their
 * numbers), the cell's whole code and its latest output, and how to change exactly that. For example:
 *   (Asked about a selection in notebook "Gradient descent", notebookId nb1)
 *   Cell 2 of 5, cellId c2, code. Selected lines 3–4 of its code:
 *     3 | w = w - lr * grad
 */
export function notebookAskText(doc: NotebookDoc, scope: NotebookAskScope): string {
  const cells = scope.cellIds.map((id) => doc.cells.findIndex((c) => c.id === id)).filter((i) => i >= 0)
  if (!cells.length) return ''
  const head = '(Asked about a selection in notebook "' + doc.title + '", notebookId ' + doc.notebookId + ')'
  const one = cells.length === 1
  const parts = cells.map((i) => {
    const c = doc.cells[i]
    const where = 'Cell ' + (i + 1) + ' of ' + doc.cells.length + ', cellId ' + c.id + ', ' + c.cell_type + '.'
    const lines: string[] = []
    if (one && scope.part === 'source' && scope.lines) lines.push(where + ' Selected lines ' + scope.lines[0] + (scope.lines[1] > scope.lines[0] ? '–' + scope.lines[1] : '') + ' of its ' + (c.cell_type === 'code' ? 'code' : 'text') + ':', numbered(c.source, scope.lines[0], scope.lines[1]))
    else if (one && scope.part === 'output') lines.push(where + ' Selected in its output:', scope.text.slice(0, SOURCE_MAX))
    else if (one && !scope.text.trim()) lines.push(where + ' The whole cell is selected.')
    else if (one) lines.push(where + ' Selected:', scope.text.slice(0, SOURCE_MAX))
    else lines.push(where)
    lines.push('Its full ' + (c.cell_type === 'code' ? 'code' : 'text') + ':', c.source ? numbered(c.source) : '(empty)')
    if (c.cell_type === 'code') {
      const outs = c.outputs ?? []
      const err = outs.some((o) => o.output_type === 'error')
      lines.push(outs.length ? 'Its latest output' + (err ? ' (an error)' : '') + ':\n' + outputsText(outs) : c.execution_count ? 'It ran with no output.' : 'It has not run yet.')
    }
    return lines.join('\n')
  })
  const range = one && scope.part === 'source' && scope.lines
  const how = 'To change this, call notebook_edit with notebookId ' + doc.notebookId + ' and the cellId' +
    (range ? ', and startLine ' + scope.lines![0] + ' and endLine ' + scope.lines![1] + ' to replace only the selected lines' : '') +
    '. Change only what was asked. The person sees your edit as a diff in the cell and can undo it. When the change should be checked, run the cell with notebook_run.'
  return [head, ...parts, how].join('\n\n')
}

export class BoardTools {
  constructor(private deps: { boards: () => BoardStore; coord: () => CoordinatorStore; scene: (e: SceneEvent) => void; snapshot?: Snapshotter; importer?: FileImporter }) {}

  async run(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolOutcome> {
    const tool = boardToolName(name)
    if (!tool) return fail('Unknown tool: ' + name)
    const args = obj(rawArgs)
    switch (tool) {
      case 'board_read': return this.read(ctx.boardId, list(args.focus).map(String))
      case 'board_snapshot': return this.snapshot(ctx.boardId, args)
      case 'board_apply_patch': return this.stepPatch(ctx, args)
      case 'board_add_note': return this.note(ctx, args)
      case 'board_add_files': return this.addFiles(ctx, args)
      case 'board_graph': return this.embed(ctx, args, 'graph')
      case 'board_matrix': return this.embed(ctx, args, 'matrix')
      case 'board_layout': return this.layout(ctx, args)
      case 'link': return this.link(ctx, args)
      case 'notebook_create':
      case 'notebook_add_cell':
      case 'notebook_edit':
      case 'notebook_run':
      case 'notebook_read': return this.notebook(tool, ctx, args)
      case 'board_create':
      case 'project_board_create': return fail(tool + ' makes a board, so main runs it (projects/createBoard.ts), not the board tools.')
      case 'delegate':
      case 'draw':
      case 'plan_submit': return fail(tool + ' runs friday sessions, so the coordinator service runs it, not the board tools.')
      case 'board_image':
      case 'board_file': return fail(tool + ' reads the file store, so main runs it (index.ts), not the board tools.')
    }
  }

  /** A compact scene with geometry facts: what a person sees, in the numbers a model cannot measure by eye. */
  private read(boardId: string, focus: string[]): ToolOutcome {
    const scene = readScene(this.deps.boards(), boardId)
    const compact = compactScene(scene.rev, scene.rows.map((r) => r.el), focus)
    const byId = new Map(scene.rows.map((r) => [String(r.el.id), r.el]))
    const elements = compact.elements.map((e) => {
      const el = byId.get(e.id)
      if (el?.type === 'notebook') return { ...e, label: str(el.title) || null, notebook: { notebookId: str(el.notebookId), title: str(el.title) } }
      if (el?.type === 'notebook-output') return { ...e, notebookOutput: { notebookId: str(el.notebookId), cellId: str(el.cellId) } }
      return e
    })
    return { text: JSON.stringify({ ...compact, elements }), isError: false, sceneRev: null }
  }

  /**
   * A picture of part of the board, so the model can look at what it drew: the elements given by ids (with their labels
   * and the arrows between them), or the region x, y, width, height, or else the whole board. One small PNG.
   */
  private async snapshot(boardId: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    if (!this.deps.snapshot) return fail('board_snapshot needs a friday window, and this friday has none.')
    const els = readScene(this.deps.boards(), boardId).rows.map((r) => r.el)
    if (!els.length) return fail('The board is empty: there is nothing to look at.')
    const ids = new Set(list(args.ids).map(String))
    const picked = ids.size ? els.filter((e) => ids.has(String(e.id)) || ids.has(String(e.containerId))) : []
    if (ids.size && !picked.length) return fail('None of these ids is on the board. Call board_read for the current ids.')
    const given = ['x', 'y', 'width', 'height'].every((k) => typeof args[k] === 'number') && Number(args.width) > 0 && Number(args.height) > 0
    const b = given ? { x: Number(args.x), y: Number(args.y), w: Number(args.width), h: Number(args.height) } : boundsOf(picked.length ? picked : els)
    const region = { x: b.x - SNAPSHOT_PAD, y: b.y - SNAPSHOT_PAD, width: b.w + SNAPSHOT_PAD * 2, height: b.h + SNAPSHOT_PAD * 2 }
    const scale = Math.min(1, SNAPSHOT_MAX_SIDE / Math.max(region.width, region.height))
    const inRegion = (e: El) => {
      const x = Number(e.x ?? 0), y = Number(e.y ?? 0)
      return x <= region.x + region.width && x + Number(e.width ?? 0) >= region.x && y <= region.y + region.height && y + Number(e.height ?? 0) >= region.y
    }
    const containers = new Set(els.filter(inRegion).map((e) => String(e.id)))
    const shown = els.filter((e) => inRegion(e) || containers.has(String(e.containerId)))
    const png = await this.deps.snapshot({ elements: shown, ...region, scale })
    if (!png) return fail('friday has no window open to draw the board in. Use board_read and the layout check instead.')
    const px = (n: number) => Math.round(n * scale)
    const note = {
      region: { x: Math.round(region.x), y: Math.round(region.y), width: Math.round(region.width), height: Math.round(region.height) },
      pixels: [px(region.width), px(region.height)], scale: Math.round(scale * 100) / 100,
      ...(scale < 0.4 ? { hint: 'Small scale: text may be hard to read. Pass fewer ids for a closer look.' } : {}),
    }
    return { text: JSON.stringify(note), isError: false, sceneRev: null, images: [{ data: png, mimeType: 'image/png' }] }
  }

  /**
   * A drawing step's patch, held to its role in code: the drawer only changes the words of what board_layout drew (the
   * layout is the engine's), and the fixer moves and resizes but never adds or deletes. Anyone else patches freely.
   */
  private stepPatch(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutcome> {
    const role = ctx.stage?.role
    if (!role) return this.patch(ctx, args)
    const rows = new Map(readScene(this.deps.boards(), ctx.boardId).rows.map((r) => [String(r.el.id), r.el]))
    const refuse = (why: string) => Promise.resolve(fail('Refused: ' + why + ' Nothing was changed.'))
    if (list(args.del).length) return refuse('a ' + role + ' does not delete.')
    for (const raw of list(args.put)) {
      const item = obj(raw)
      const el = rows.get(str(item.id))
      if (!el) return refuse('a ' + role + ' does not add elements' + (item.id ? ' (' + str(item.id) + ' is not on the board).' : '.'))
      if (item.type !== undefined && item.type !== el.type) return refuse(str(item.id) + ' is a ' + String(el.type) + '; a ' + role + ' does not change types.')
      const keys = Object.keys(item).filter((k) => k !== 'id' && k !== 'type')
      if (role === 'drawer' && keys.some((k) => k !== 'text')) return refuse('the drawer changes words only: put { id, text }. The layout is the engine\'s, so ' + keys.filter((k) => k !== 'text').join(', ') + ' cannot change.')
    }
    return this.patch(ctx, args)
  }

  private async patch(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutcome> {
    // code is formatted before the board is read, so the read and the write stay one step
    const formatted = await Promise.all(list(args.put).map(async (raw) => {
      const item = obj(raw)
      const code = codeOf(item)
      return code ? { ...item, text: await formatCode(code.code, code.lang), code: true } : raw
    }))
    args = { ...args, put: formatted }
    const store = this.deps.boards()
    const scene = readScene(store, ctx.boardId)
    const byId = new Map(scene.rows.map((r) => [String(r.el.id), r]))
    // a graph's or a matrix's spec is checked here too, so no path puts one on the board that the page cannot draw
    for (const raw of list(args.put)) {
      const item = obj(raw)
      const type = str(item.type) || String(byId.get(item.id as string)?.el.type ?? '')
      if ((type !== 'graph' && type !== 'matrix') || !('spec' in item)) continue
      const parsed = type === 'graph' ? parseGraphSpec(item.spec) : parseMatrixSpec(item.spec)
      if (!parsed.ok) return fail('The spec of ' + type + ' ' + str(item.id) + ' is not valid. Nothing was changed. Fix these:\n- ' + parsed.errors.join('\n- '), scene.rev)
      item.spec = parsed.spec
    }
    // a web element loads its url as a live page, so only an http(s) address goes on the board
    for (const raw of list(args.put)) {
      const item = obj(raw)
      const was = byId.get(item.id as string)?.el
      if ((str(item.type) || String(was?.type ?? '')) !== 'web') continue
      if (!isWebUrl(item.url ?? was?.url)) return fail('Web element ' + (str(item.id) || '(new)') + ' needs url, an http or https address. Nothing was changed.', scene.rev)
    }
    const baseRev = Number(args.baseRev)
    if (!Number.isInteger(baseRev) || baseRev < 0) return fail('baseRev must be a whole number: call board_read to get the current rev.', scene.rev)
    const del = list(args.del).map(String).filter((id) => byId.has(id))
    const gone = new Set(del)
    // the elements an arrow may bind to: what is on the board after this patch (an arrow's binding to any other id is dropped)
    const live = new Map(scene.rows.filter((r) => !gone.has(String(r.el.id))).map((r) => [String(r.el.id), String(r.el.type)]))
    const items = list(args.put).map((raw) => {
      const item = obj(raw)
      const id = str(item.id) || newElementId()
      const existing = byId.get(id)?.el ?? getElement(store, ctx.boardId, id)
      live.set(id, String(item.type ?? existing?.type ?? 'rectangle'))
      return { item, id, existing }
    })
    const put: ElementPut[] = []
    let nextKeys: string[] = []
    const additions: El[] = []
    for (const { item, id, existing } of items) {
      const el = normalizeElement({ ...item, id }, existing, live)
      const z = byId.get(id)?.z
      if (z) put.push({ id, z, el })
      else additions.push(el)
    }
    if (additions.length) {
      const last = scene.rows.length ? scene.rows[scene.rows.length - 1].z : null
      nextKeys = keysBetween(last, null, additions.length)
      additions.forEach((el, i) => put.push({ id: String(el.id), z: nextKeys[i], el }))
    }
    // bound arrow ends stop at their shapes' outlines, as on the canvas, not at the points the agent gave
    const board = new Map(scene.rows.filter((r) => !gone.has(String(r.el.id))).map((r) => [String(r.el.id), r.el]))
    for (const p of put) board.set(p.id, p.el)
    const putIndex = new Map(put.map((p, i) => [p.id, i]))
    for (const el of placeArrows(board, new Set(putIndex.keys()))) {
      const id = String(el.id)
      const i = putIndex.get(id)
      if (i !== undefined) put[i] = { ...put[i], el }
      else put.push({ id, z: byId.get(id)!.z, el: { ...el, version: Number(el.version ?? 0) + 1 } })
    }
    // deleting a shape deletes the text bound in it, as on the canvas (gone is only the ids asked for, so the text ids added here are not in it)
    for (const r of scene.rows) if (r.el.type === 'text' && gone.has(String(r.el.containerId)) && !gone.has(String(r.el.id))) del.push(String(r.el.id))
    if (!put.length && !del.length) return fail('Nothing to change: put and del were empty.', scene.rev)
    const res = store.patch({
      id: ctx.boardId, baseRev, put, del, actor: 'agent',
      activity: str(args.summary) || describe(put.length, del.length),
      commandId: commandIdOf(ctx),
    })
    const refused = new Set(res.conflicts.map((c) => c.id))
    const appliedPut = put.filter((p) => !refused.has(p.id))
    const appliedDel = del.filter((id) => !refused.has(id))
    if (appliedPut.length || appliedDel.length) {
      this.deps.scene({ boardId: ctx.boardId, rev: res.rev, put: appliedPut, del: appliedDel, runId: ctx.runId, label: str(args.summary) || describe(appliedPut.length, appliedDel.length) })
      const from = ctx.toolCallId
      // one transaction for all the links, not one commit per element
      if (from) store.tx(() => { for (const p of appliedPut) this.deps.coord().addLink({ boardId: ctx.boardId, fromKind: 'tool_call', fromId: from, toKind: 'element', toId: p.id, role: 'created', anchor: anchorOf(p.el, res.rev) }) })
    }
    let layout
    if (appliedPut.length) {
      // the board as the patch left it, in draw order, without reading it again: what was put is as the store keeps it (JSON), and the store puts before it deletes
      const after = new Map(scene.rows.map((r) => [String(r.el.id), r]))
      for (const p of appliedPut) after.set(p.id, { z: p.z, el: JSON.parse(JSON.stringify(p.el)) as El })
      for (const id of appliedDel) after.delete(id)
      const rows = [...after.values()].sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : 0))
      layout = layoutOf(rows.map((r) => r.el), appliedPut, byId, ctx.stage)
    }
    const body = {
      rev: res.rev,
      applied: { put: appliedPut.map((p) => p.id), del: appliedDel },
      conflicts: res.conflicts.map((c) => ({ id: c.id, current: c.el })),
      ...(res.conflicts.length ? { hint: 'These were changed after your baseRev and were not applied. Read the board again and retry with the new rev.' } : {}),
      ...(layout ? { layout } : {}),
    }
    return { text: JSON.stringify(body), isError: false, sceneRev: appliedPut.length || appliedDel.length ? res.rev : null, putIds: appliedPut.map((p) => p.id) }
  }

  /**
   * A diagram plan, laid out by the engine (diagram/layout.ts) and put on the board as one patch: right of the element
   * near, or right of everything on the board when that spot is taken, so a drawing never lands on another one. The
   * patch path does the rest (arrow ends, the layout check, links).
   */
  private async layout(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutcome> {
    const raw = args.plan ?? ctx.plan
    if (!raw) return fail('plan is required: sections, boxes and edges, as the plan schema says. friday\'s drawing step may omit it.')
    const parsed = parsePlan(raw)
    if (!parsed.ok) return fail('The plan is not valid. Fix these and call board_layout again:\n- ' + parsed.errors.join('\n- '))
    const store = this.deps.boards()
    const scene = readScene(store, ctx.boardId)
    const nearId = str(args.near) || ctx.near || ''
    const near = nearId ? scene.rows.find((r) => String(r.el.id) === nearId)?.el : undefined
    const all = scene.rows.map((r) => r.el)
    const b = near ? boundsOf([near]) : boundsOf(all)
    const origin: [number, number] = all.length ? [Math.round(b.x + b.w + 160), Math.round(b.y)] : [0, 0]
    let out = await layoutPlan(parsed.plan, { origin, prefix: 'd' + randomUUID().slice(0, 6) + '_' })
    const beside = parsed.plan.notebook ? NOTEBOOK_GAP + NOTEBOOK_WIDTH : 0
    const room = { x: origin[0] - DRAW_MARGIN, y: origin[1] - DRAW_MARGIN, w: out.width + beside + DRAW_MARGIN * 2, h: out.height + DRAW_MARGIN * 2 }
    if (all.some((e) => meets(boundsOf([e]), room))) {
      const whole = boundsOf(all)
      const dx = Math.round(whole.x + whole.w + DRAW_MARGIN) - origin[0]
      origin[0] += dx
      out = { ...out, elements: out.elements.map((e) => ({ ...e, x: Number(e.x ?? 0) + dx })) }
    }
    const res = await this.patch(ctx, { baseRev: scene.rev, put: out.elements, del: [], summary: parsed.plan.title ? 'Drew ' + parsed.plan.title.slice(0, 60) : 'Drew a diagram' })
    if (res.isError) return res
    const body = JSON.parse(res.text) as { rev: number; applied: { put: string[] }; conflicts: unknown[]; layout?: unknown }
    const notebook = parsed.plan.notebook ? await this.planNotebook(ctx, raw, parsed.plan.notebook, { x: origin[0] + out.width + NOTEBOOK_GAP, y: origin[1] }) : null
    const card = notebook && 'elementId' in notebook ? notebook : null
    return {
      text: JSON.stringify({
        rev: card?.rev ?? body.rev, elements: body.applied.put.length, boxes: out.boxes,
        ...(out.skippedEdges.length ? { skippedEdges: out.skippedEdges } : {}),
        region: { x: origin[0], y: origin[1], width: out.width, height: out.height },
        ...(notebook ? { notebook } : {}),
        ...(body.conflicts.length ? { conflicts: body.conflicts } : {}), layout: body.layout,
      }),
      isError: false, sceneRev: card?.rev ?? res.sceneRev, putIds: [...(res.putIds ?? []), ...(card ? [card.elementId] : [])],
    }
  }

  /**
   * A graph or a matrix (shared/graphSpec.ts, shared/matrixSpec.ts): the spec checked, then one element put through the
   * patch path, at x, y, or right of near, or right of the board. With id, the element on the board gets the new spec
   * and keeps its place, its size and the person's slider values.
   */
  private async embed(ctx: ToolContext, args: Record<string, unknown>, type: 'graph' | 'matrix'): Promise<ToolOutcome> {
    const parsed = type === 'graph' ? parseGraphSpec(args.spec) : parseMatrixSpec(args.spec)
    if (!parsed.ok) return fail('The ' + type + ' spec is not valid. Fix these and call board_' + type + ' again:\n- ' + parsed.errors.join('\n- '))
    const store = this.deps.boards()
    const scene = readScene(store, ctx.boardId)
    const id = str(args.id)
    const existing = id ? scene.rows.find((r) => String(r.el.id) === id)?.el : undefined
    if (id && !existing) return fail('There is no element ' + id + ' on the board. Leave id out to draw a new ' + type + '.', scene.rev)
    if (existing && existing.type !== type) return fail(id + ' is a ' + String(existing.type) + ', not a ' + type + '.', scene.rev)
    const size = type === 'graph' ? graphSize(parsed.spec as GraphSpec) : matrixSize(parsed.spec as MatrixSpec)
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    const width = n(args.width) ?? (existing ? Number(existing.width) : size.width)
    const height = n(args.height) ?? (existing ? Number(existing.height) : size.height)
    let x = n(args.x), y = n(args.y)
    if (x === null || y === null) {
      const near = str(args.near) ? scene.rows.find((r) => String(r.el.id) === str(args.near))?.el : undefined
      if (existing) { x = Number(existing.x); y = Number(existing.y) }
      else if (near) { const b = boundsOf([near]); x = b.x + b.w + 56; y = b.y }
      else if (scene.rows.length) { const b = boundsOf(scene.rows.map((r) => r.el)); x = b.x + b.w + 160; y = b.y }
      else { x = 0; y = 0 }
    }
    const title = parsed.spec.title
    const res = await this.patch(ctx, {
      baseRev: scene.rev,
      put: [{ id: id || newElementId(), type, x, y, width, height, spec: parsed.spec }],
      del: [],
      summary: (existing ? 'Changed' : 'Drew') + ' a ' + type + (title ? ': ' + title.replace(/\$/g, '').slice(0, 60) : ''),
    })
    if (res.isError) return res
    const body = JSON.parse(res.text) as { rev: number; applied: { put: string[] }; conflicts: unknown[]; layout?: unknown }
    return {
      text: JSON.stringify({ id: body.applied.put[0] ?? id, rev: body.rev, region: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }, ...(body.conflicts.length ? { conflicts: body.conflicts } : {}), layout: body.layout }),
      isError: false, sceneRev: res.sceneRev, putIds: res.putIds,
    }
  }

  /**
   * The notebook tools, on the notebook service (notebook/api.ts): the cells live in the .ipynb main owns, and the board
   * holds one notebook element that points at it. Every cell an agent runs passes the guard first (notebook/guard.ts).
   */
  private async notebook(tool: BoardToolName, ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutcome> {
    const api = notebooks
    if (!api) return fail(NO_NOTEBOOKS)
    if (tool === 'notebook_create') return this.notebookCreate(api, ctx, args)
    const notebookId = str(args.notebookId)
    let doc: NotebookDoc
    try {
      doc = await api.open(notebookId)
    } catch {
      return fail('There is no notebook ' + notebookId + '. board_read lists the notebooks on the board with their notebookId.')
    }
    if (doc.boardId !== ctx.boardId) return fail('Notebook ' + notebookId + ' is on another board.')
    const ok = (body: unknown): ToolOutcome => ({ text: JSON.stringify(body), isError: false, sceneRev: null })
    const cellId = str(args.cellId)
    const index = (id: string) => doc.cells.findIndex((c) => c.id === id)
    const noCell = (id: string) => fail('There is no cell ' + id + ' in notebook ' + notebookId + '. notebook_read lists its cells.')
    try {
      if (tool === 'notebook_read') return ok({ notebookId, title: doc.title, cells: doc.cells.map(cellView) })
      if (tool === 'notebook_add_cell') {
        const after = str(args.after) || doc.cells.at(-1)?.id || null
        if (after && index(after) < 0) return noCell(after)
        const next = await api.patch(notebookId, { op: 'add', cell: { cell_type: args.type === 'markdown' ? 'markdown' : 'code', source: str(args.source) }, after })
        const added = next.cells.findIndex((c) => index(c.id) < 0)
        return ok({ notebookId, cellId: next.cells[added]?.id ?? null, cell: added + 1 })
      }
      if (tool === 'notebook_edit') {
        if (index(cellId) < 0) return noCell(cellId)
        const edit = editLines(doc.cells[index(cellId)].source, str(args.source), args.startLine, args.endLine)
        if ('error' in edit) return fail(edit.error)
        await api.patch(notebookId, { op: 'edit', cellId, source: edit.source })
        return ok({ notebookId, cellId, cell: index(cellId) + 1, edited: true, hint: 'Its old outputs stay until it runs: call notebook_run.' })
      }
      if (cellId && index(cellId) < 0) return noCell(cellId)
      if (cellId && doc.cells[index(cellId)].cell_type !== 'code') return fail('Cell ' + cellId + ' is a markdown cell: only code cells run.')
      const ids = cellId ? [cellId] : doc.cells.filter((c) => c.cell_type === 'code').map((c) => c.id)
      if (!ids.length) return fail('Notebook ' + notebookId + ' has no code cells to run.')
      return ok({ notebookId, ...(await runCells(api, doc, ids)) })
    } catch (err) {
      return fail('The notebook service failed: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  /** A new notebook: the file first (the service), then its card on the board, then, with run, each code cell once. */
  private async notebookCreate(api: NotebookApi, ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutcome> {
    const cells = list(args.cells).map(obj).map((c) => ({ cell_type: c.type === 'markdown' ? 'markdown' as const : 'code' as const, source: str(c.source) }))
    let doc: NotebookDoc
    try {
      doc = await api.create({ boardId: ctx.boardId, title: str(args.title).trim() || 'Notebook', ...(cells.length ? { cells } : {}) })
    } catch (err) {
      return fail('friday could not make the notebook: ' + (err instanceof Error ? err.message : String(err)))
    }
    const placed = this.placeNotebook(ctx, doc, { near: str(args.near) })
    if (!placed) return fail('The board changed while the notebook was being placed; call notebook_create again.')
    let run: Awaited<ReturnType<typeof runCells>> | { error: string } | null = null
    if (args.run === true) {
      const ids = doc.cells.filter((c) => c.cell_type === 'code').map((c) => c.id)
      run = await runCells(api, doc, ids).catch((err) => ({ error: 'The notebook service failed: ' + (err instanceof Error ? err.message : String(err)) }))
    }
    return {
      text: JSON.stringify({ notebookId: doc.notebookId, elementId: placed.id, rev: placed.rev, cells: doc.cells.map((c) => ({ id: c.id, type: c.cell_type })), ...(run ? { run } : {}) }),
      isError: false, sceneRev: placed.rev, putIds: [placed.id],
    }
  }

  /**
   * A notebook's card on the board, 560 wide and as tall as its cells: at x, y, or right of near, or right of the board.
   * The card holds only where the file is (canvas/types.ts NotebookElement), so it is put as it is, linked to the call.
   */
  private placeNotebook(ctx: ToolContext, doc: NotebookDoc, at: { near: string } | { x: number; y: number }): { id: string; rev: number } | null {
    const store = this.deps.boards()
    const scene = readScene(store, ctx.boardId)
    let x = 0, y = 0
    const near = 'near' in at && at.near ? scene.rows.find((r) => String(r.el.id) === at.near)?.el : undefined
    if ('x' in at) { x = at.x; y = at.y }
    else if (near) { const b = boundsOf([near]); x = b.x + b.w + 56; y = b.y }
    else if (scene.rows.length) { const b = boundsOf(scene.rows.map((r) => r.el)); x = b.x + b.w + 160; y = b.y }
    const el: El = {
      ...normalizeElement({ type: 'notebook', x: Math.round(x), y: Math.round(y), width: NOTEBOOK_WIDTH, height: notebookHeight(doc.cells) }, null),
      notebookId: doc.notebookId, path: doc.path, title: doc.title,
    }
    const id = String(el.id)
    const z = keysBetween(scene.rows.length ? scene.rows[scene.rows.length - 1].z : null, null, 1)[0]
    const label = 'Made a notebook: ' + doc.title.slice(0, 60)
    const res = store.patch({ id: ctx.boardId, baseRev: scene.rev, put: [{ id, z, el }], del: [], actor: 'agent', activity: label, commandId: commandIdOf(ctx) })
    if (res.conflicts.length) return null
    this.deps.scene({ boardId: ctx.boardId, rev: res.rev, put: [{ id, z, el }], del: [], runId: ctx.runId, label })
    if (ctx.toolCallId) this.deps.coord().addLink({ boardId: ctx.boardId, fromKind: 'tool_call', fromId: ctx.toolCallId, toKind: 'element', toId: id, role: 'created', anchor: anchorOf(el, res.rev) })
    return { id, rev: res.rev }
  }

  /**
   * A plan's notebook (an explainer's runnable example), as a card right of the drawing. A plan laid out again (draw's
   * relayout) gets a new card for the same notebook, so one draw never leaves two notebook files.
   */
  private async planNotebook(ctx: ToolContext, raw: unknown, nb: NonNullable<DiagramPlan['notebook']>, at: { x: number; y: number }): Promise<{ notebookId: string; elementId: string; rev: number } | { skipped: string }> {
    const api = notebooks
    if (!api) return { skipped: NO_NOTEBOOKS }
    const key = raw && typeof raw === 'object' ? raw : null
    try {
      const doc = (key && planNotebooks.get(key)) || await api.create({ boardId: ctx.boardId, title: nb.title, cells: nb.cells.map((c) => ({ cell_type: c.type, source: c.source })) })
      if (key) planNotebooks.set(key, doc)
      const placed = this.placeNotebook(ctx, doc, at)
      return placed ? { notebookId: doc.notebookId, elementId: placed.id, rev: placed.rev } : { skipped: 'The board changed while the notebook was being placed.' }
    } catch (err) {
      return { skipped: 'friday could not make the notebook: ' + (err instanceof Error ? err.message : String(err)) }
    }
  }

  /** A short text note next to an element (or at a point), linked back to the tool call that wrote it. */
  private note(ctx: ToolContext, args: Record<string, unknown>): ToolOutcome {
    const store = this.deps.boards()
    const scene = readScene(store, ctx.boardId)
    const text = str(args.text).trim()
    if (!text) return fail('text is required.', scene.rev)
    const near = str(args.near) ? getElement(store, ctx.boardId, str(args.near)) : null
    const fontSize = 16
    const box: El = { ...normalizeElement({ type: 'text', text, fontSize, x: 0, y: 0 }, null), version: 1 }
    setTextSize(box, text, fontSize)
    box.width = Math.min(Number(box.width), 280)
    box.height = Math.ceil(String(text).length * fontSize * 0.58 / Number(box.width) + 1) * fontSize * 1.25
    if (typeof args.x === 'number' && typeof args.y === 'number') {
      box.x = args.x
      box.y = args.y
    } else if (near) {
      box.x = Number(near.x ?? 0) + Number(near.width ?? 0) + 28
      box.y = Number(near.y ?? 0)
    } else {
      const b = boundsOf(scene.rows.map((r) => r.el))
      box.x = b.x + b.w + 60
      box.y = b.y
    }
    const id = newElementId()
    box.id = id
    const last = scene.rows.length ? scene.rows[scene.rows.length - 1].z : null
    const z = keysBetween(last, null, 1)[0]
    const res = store.patch({
      id: ctx.boardId, baseRev: scene.rev, put: [{ id, z, el: box }], del: [], actor: 'agent', activity: 'Added a note',
      commandId: commandIdOf(ctx),
    })
    if (res.conflicts.length) return fail('The board changed while the note was being added; try again.', res.rev)
    this.deps.scene({ boardId: ctx.boardId, rev: res.rev, put: [{ id, z, el: box }], del: [], runId: ctx.runId, label: 'Added a note' })
    if (ctx.toolCallId) this.deps.coord().addLink({ boardId: ctx.boardId, fromKind: 'tool_call', fromId: ctx.toolCallId, toKind: 'element', toId: id, role: 'created', anchor: anchorOf(box, res.rev) })
    if (near) this.deps.coord().addLink({ boardId: ctx.boardId, fromKind: 'element', fromId: id, toKind: 'element', toId: String(near.id ?? ''), role: 'beside', anchor: anchorOf(near, res.rev) })
    const code = this.codeRef(ctx, obj(args.code))
    if (code.id) this.deps.coord().addLink({ boardId: ctx.boardId, fromKind: 'element', fromId: id, toKind: 'code_ref', toId: code.id, role: 'about', anchor: anchorOf(box, res.rev) })
    return { text: JSON.stringify({ id, rev: res.rev, ...(code.id ? { codeRef: code.id } : {}), ...(code.error ? { codeError: code.error } : {}) }), isError: false, sceneRev: res.rev }
  }

  /**
   * Files from this Mac as cards, the way a drop makes them: each path is checked (localFile.ts), read in by the page's
   * import (a document, an image) or opened in place (a notebook), and every card that made it lands in one patch, so
   * one undo step. A file that cannot be added is skipped with the reason; the others still go on.
   */
  private async addFiles(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolOutcome> {
    const importer = this.deps.importer
    if (!importer) return fail('board_add_files needs the friday window, and this friday has none.')
    const paths = list(args.paths).map(String)
    if (!paths.length) return fail('paths is empty: name the files to add.')
    const nearId = str(args.near)
    if (nearId && !getElement(this.deps.boards(), ctx.boardId, nearId)) return fail('There is no element ' + nearId + ' on the board. Call board_read for the current ids, or leave near out.')
    const base = importer.projectDir(ctx.boardId)
    const cards: { path: string; card: El }[] = []
    const skipped: { path: string; reason: string }[] = []
    const seen = new Set<string>()
    for (const raw of paths) {
      const file = await checkLocalFile(raw, base)
      if ('reason' in file) { skipped.push({ path: raw, reason: file.reason }); continue }
      if (seen.has(file.path)) { skipped.push({ path: raw, reason: 'is listed twice' }); continue }
      seen.add(file.path)
      if (isNotebookPath(file.path)) {
        if (!notebooks) { skipped.push({ path: raw, reason: NO_NOTEBOOKS }); continue }
        try {
          const doc = await notebooks.adopt({ boardId: ctx.boardId, path: file.path })
          cards.push({ path: raw, card: { type: 'notebook', width: NOTEBOOK_WIDTH, height: notebookHeight(doc.cells), notebookId: doc.notebookId, path: doc.path, title: doc.title } })
        } catch (err) {
          skipped.push({ path: raw, reason: (err instanceof Error ? err.message : String(err)).replace(/^friday: /, '') })
        }
        continue
      }
      const r = await importer.read(file)
      if ('error' in r) skipped.push({ path: raw, reason: r.error.replace(/^“[^”]*”:?\s*/, '').replace(/\.$/, '') })
      else cards.push({ path: raw, card: r.card })
    }
    if (!cards.length) return { text: JSON.stringify({ added: [], skipped }), isError: true, sceneRev: null }

    const store = this.deps.boards()
    const scene = readScene(store, ctx.boardId)
    const sizes = cards.map(({ card }) => ({ w: Number(card.width), h: Number(card.height) }))
    const obstacles: Box[] = scene.rows.filter((r) => !(r.el.type === 'text' && r.el.containerId)).map((r) => { const b = boundsOf([r.el]); return { x: b.x, y: b.y, w: b.w, h: b.h } })
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    const x = n(args.x), y = n(args.y)
    let row: Box[]
    if (x !== null && y !== null) row = rowAt(sizes, Math.round(x), Math.round(y))
    else {
      const near = nearId ? scene.rows.find((r) => String(r.el.id) === nearId)?.el : undefined
      const nb = near ? boundsOf([near]) : null
      const size = rowSize(sizes)
      const view = nb ? null : await importer.view(ctx.boardId)
      const all = scene.rows.length ? boundsOf(scene.rows.map((r) => r.el)) : null
      const [ax, ay] = nb ? [nb.x + nb.w + NOTEBOOK_GAP, nb.y]
        : view ? [view[0] - size.w / 2, view[1] - size.h / 2]
        : all ? [all.x + all.w + DRAW_MARGIN, all.y] : [0, 0]
      row = placeRow(sizes, obstacles, ax, ay)
    }
    const els = cards.map(({ card }, i) => {
      const { type, width, height, ...record } = card
      const el = normalizeElement({ type, x: row[i].x, y: row[i].y, width, height, ...record }, null)
      return type === 'notebook' ? { ...el, notebookId: record.notebookId, path: record.path, title: record.title } : el
    })
    const keys = keysBetween(scene.rows.length ? scene.rows[scene.rows.length - 1].z : null, null, els.length)
    const put: ElementPut[] = els.map((el, i) => ({ id: String(el.id), z: keys[i], el }))
    const label = cards.length === 1 ? 'Added ' + String(cards[0].card.name ?? cards[0].card.title ?? 'a file').slice(0, 60) : 'Added ' + cards.length + ' files'
    const res = store.patch({ id: ctx.boardId, baseRev: scene.rev, put, del: [], actor: 'agent', activity: label, commandId: commandIdOf(ctx) })
    if (res.conflicts.length) return fail('The board changed while the files were being placed; call board_add_files again.', res.rev)
    this.deps.scene({ boardId: ctx.boardId, rev: res.rev, put, del: [], runId: ctx.runId, label })
    const from = ctx.toolCallId
    if (from) store.tx(() => { for (const p of put) this.deps.coord().addLink({ boardId: ctx.boardId, fromKind: 'tool_call', fromId: from, toKind: 'element', toId: p.id, role: 'created', anchor: anchorOf(p.el, res.rev) }) })
    const added = cards.map(({ path, card }, i) => ({
      path, id: String(els[i].id), type: String(card.type), ...(card.fileId ? { fileId: String(card.fileId) } : {}), ...(card.notebookId ? { notebookId: String(card.notebookId) } : {}),
      ...(card.type === 'file' ? { pages: card.pages ?? null, previews: Number(card.rendered ?? 0) } : {}),
    }))
    return { text: JSON.stringify({ rev: res.rev, added, skipped }), isError: false, sceneRev: res.rev, putIds: put.map((p) => p.id) }
  }

  /** A code_refs row for a note's code argument: path relative to the session's folder, an excerpt of up to 20 lines. */
  private codeRef(ctx: ToolContext, c: Record<string, unknown>): { id: string | null; error: string | null } {
    const path = str(c.path).replace(/^\.\//, '')
    if (!path) return { id: null, error: null }
    if (!ctx.code) return { id: null, error: 'This board has no project, so the note was not linked to code.' }
    const full = resolve(ctx.code.dir, path)
    if (isAbsolute(path) || !full.startsWith(ctx.code.dir + sep)) return { id: null, error: 'code.path must be inside the working folder.' }
    const start = Number.isInteger(c.startLine) ? Number(c.startLine) : null
    const end = Number.isInteger(c.endLine) ? Math.max(Number(c.endLine), start ?? 0) : start
    let excerpt: string | null = null
    try {
      const all = readFileSync(full, 'utf8').split('\n')
      excerpt = (start ? all.slice(start - 1, Math.min(end ?? start, start + 19)) : all.slice(0, 20)).join('\n').slice(0, 4000)
    } catch {
      return { id: null, error: 'No such file: ' + path }
    }
    const id = this.deps.coord().addCodeRef({
      projectId: ctx.code.projectId, kind: str(c.symbol) ? 'symbol' : start ? 'range' : 'file', path: relative(ctx.code.dir, full), repoPath: ctx.code.repoPath,
      commitSha: ctx.code.commit, startLine: start, endLine: end, symbol: str(c.symbol) || null, runId: ctx.code.runId, excerpt,
    })
    return { id, error: null }
  }

  /** Points the run's last message at elements, so the person sees them highlight as they read (role mentions). */
  private link(ctx: ToolContext, args: Record<string, unknown>): ToolOutcome {
    const ids = list(args.elementIds).map(String).filter(Boolean).slice(0, 100)
    if (!ids.length) return fail('elementIds is required.')
    const from = ctx.messageId ?? ctx.runId
    if (!from) return fail('link points a coordinator message at shapes, so it works only inside a friday chat session.')
    const role = str(args.role) || 'mentions'
    const linked: string[] = []
    const missing: string[] = []
    for (const id of ids) {
      const el = getElement(this.deps.boards(), ctx.boardId, id)
      if (!el) { missing.push(id); continue }
      this.deps.coord().addLink({
        boardId: ctx.boardId, fromKind: ctx.messageId ? 'message' : 'run', fromId: from,
        toKind: 'element', toId: id, role, anchor: anchorOf(el, 0),
      })
      linked.push(id)
    }
    return { text: JSON.stringify({ linked, ...(missing.length ? { missing } : {}) }), isError: false, sceneRev: null }
  }
}

/**
 * The layout check on what a patch put, as the tool result reports it: ok, or the problems with what to do about each.
 * A new drawing, or one with problems, also asks for one look with board_snapshot; a small edit that checks clean does not.
 */
function layoutOf(board: El[], put: ElementPut[], before: ReadonlyMap<string, unknown>, stage?: ToolContext['stage']) {
  const ids = put.map((p) => p.id)
  const { problems, more } = lintLayout(board, new Set(ids))
  const added = put.filter((p) => !before.has(p.id) && ['rectangle', 'ellipse', 'diamond'].includes(String(p.el.type))).length
  const look = problems.length || added >= 3
    ? { snapshot: 'Call board_snapshot once with ids ' + JSON.stringify(ids.slice(0, 50)) + ' to look at it before you answer.' }
    : {}
  if (!problems.length) return { ok: true, ...look }
  return {
    ok: false,
    problems: problems.map((v) => ({ rule: v.rule, ids: v.ids, what: v.what, ...(v.distance !== undefined ? { distance: v.distance, min: v.min } : {}), fix: FIXES[v.rule] })),
    ...(more ? { more } : {}),
    next: stage?.role === 'fixer' ? afterRound(stage.round, stage.cap)
      : stage?.role === 'drawer' ? 'Leave these: friday hands layout problems to the fixer after you.'
      : 'Fix these with one more board_apply_patch before you answer (at most 2 rounds); say what is left if you cannot.',
    ...look,
  }
}

/** The undo step the page sees: one per tool call, and one per outside call. */
const commandIdOf = (ctx: ToolContext) => 'agent:' + (ctx.toolCallId ?? 'mcp:' + randomUUID())

const describe = (put: number, del: number) => (put && del ? `Edited ${put} and deleted ${del}` : del ? `Deleted ${del}` : `Edited ${put}`)

/** A notebook card's width, and its gap from what it sits beside. */
const NOTEBOOK_WIDTH = 560
const NOTEBOOK_GAP = 56

/** A notebook card's first height: a title bar, then each cell's lines (up to 12) and room for a code cell's output. */
const notebookHeight = (cells: { cell_type: string; source: string }[]) =>
  Math.min(1200, Math.max(200, 56 + cells.reduce((h, c) => h + 32 + 20 * Math.min(12, c.source.split('\n').length) + (c.cell_type === 'code' ? 80 : 0), 0)))

/** Notebooks a plan made, by the plan object: draw's relayout lays the same plan out again and reuses its notebook. */
const planNotebooks = new WeakMap<object, NotebookDoc>()

/**
 * Code cells run in order, each checked by the guard first. A refused cell or one that fails stops the run: the cells
 * after it may need what it defines. Each cell comes back with its outputs as text, so the model reads what ran.
 */
async function runCells(api: NotebookApi, doc: NotebookDoc, ids: string[]) {
  const ran: Record<string, unknown>[] = []
  for (const id of ids) {
    const i = doc.cells.findIndex((c) => c.id === id)
    const guard = checkAgentCode(doc.cells[i].source)
    if (!guard.ok) { ran.push({ cellId: id, cell: i + 1, ran: false, refused: guard.reason }); break }
    const r = await api.run({ boardId: doc.boardId, notebookId: doc.notebookId, cellId: id })
    const saved = await api.cell(doc.notebookId, id)
    ran.push({ cellId: id, cell: i + 1, ok: r.ok, executionCount: r.executionCount, output: outputsText(saved?.outputs ?? []), ...(r.error ? { error: r.error } : {}) })
    if (!r.ok) break
  }
  const left = ids.slice(ran.length)
  const first = doc.cells.findIndex((c) => c.id === ids[0])
  const line = doc.cells[first]?.source.split('\n').find((l) => l.trim())?.trim() ?? ''
  const step = (ids.length > 1 ? 'Run cells ' + (first + 1) + '–' + (doc.cells.findIndex((c) => c.id === ids[ids.length - 1]) + 1) : 'Run cell ' + (first + 1)) + (line ? ': ' + line.slice(0, 60) : '')
  return { step, cells: ran, ...(left.length ? { notRun: left } : {}) }
}

/** A cell for notebook_read: its source, and a code cell's last outputs as text. */
/**
 * A cell's new source: source for the whole cell, or with startLine (and endLine, 1-based and inclusive) source in place
 * of those lines only. "a\nb\nc", "B", 2 → "a\nB\nc". startLine one past the end appends.
 */
export function editLines(old: string, source: string, startLine: unknown, endLine: unknown): { source: string } | { error: string } {
  if (startLine === undefined || startLine === null) return { source }
  const lines = old.split('\n')
  const a = Number(startLine), b = endLine === undefined || endLine === null ? (a === lines.length + 1 ? a - 1 : a) : Number(endLine)
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a - 1 || a > lines.length + 1 || b > lines.length) {
    return { error: 'Lines ' + startLine + '–' + (endLine ?? startLine) + ' are not in the cell: it has ' + lines.length + ' lines. notebook_read shows them.' }
  }
  return { source: [...lines.slice(0, a - 1), ...source.replace(/\n$/, '').split('\n'), ...lines.slice(b)].join('\n') }
}

const cellView = (c: NbCell) => ({
  id: c.id, type: c.cell_type, source: c.source,
  ...(c.cell_type === 'code' ? { executionCount: c.execution_count ?? null, output: outputsText(c.outputs ?? []) } : {}),
})

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g
const OUTPUT_MAX = 3000
const joined = (v: unknown) => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '')

function outputsText(outputs: NbOutput[]): string {
  const all = outputs.map(outputText).filter(Boolean).join('\n').replace(/\n+$/, '')
  return all.length > OUTPUT_MAX ? all.slice(0, OUTPUT_MAX) + '… (' + (all.length - OUTPUT_MAX) + ' more characters)' : all
}

/** One output as the model reads it: text as text, a picture as "[image/png 640×480]", an error as its name, message and last line. */
function outputText(o: NbOutput): string {
  if (o.output_type === 'stream') return o.text.replace(ANSI, '')
  if (o.output_type === 'error') {
    const head = o.ename + ': ' + o.evalue
    const last = o.traceback.flatMap((t) => t.replace(ANSI, '').split('\n')).map((l) => l.trim()).filter((l) => l && l !== head).at(-1)
    return last ? head + '\n' + last : head
  }
  const image = ['image/png', 'image/jpeg', 'image/svg+xml'].find((k) => k in o.data)
  if (image) {
    const size = imageSize(image, o.data[image], o.metadata[image])
    return '[' + image + (size ? ' ' + size : '') + ']'
  }
  if ('text/plain' in o.data) return joined(o.data['text/plain']).replace(ANSI, '')
  return '[' + Object.keys(o.data).join(', ') + ']'
}

/** "640×480" from the output's metadata, or from a PNG's header; null when neither says. */
function imageSize(mime: string, data: unknown, meta: unknown): string | null {
  const m = obj(meta)
  if (typeof m.width === 'number' && typeof m.height === 'number') return m.width + '×' + m.height
  if (mime !== 'image/png') return null
  const head = Buffer.from(joined(data).replace(/\s+/g, '').slice(0, 44), 'base64')
  if (head.length < 24 || head.toString('latin1', 1, 4) !== 'PNG') return null
  return head.readUInt32BE(16) + '×' + head.readUInt32BE(20)
}

/** The room between a drawing and anything else on the board. */
const DRAW_MARGIN = 160

const meets = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function boundsOf(els: El[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const e of els) {
    x0 = Math.min(x0, Number(e.x ?? 0))
    y0 = Math.min(y0, Number(e.y ?? 0))
    x1 = Math.max(x1, Number(e.x ?? 0) + Number(e.width ?? 0))
    y1 = Math.max(y1, Number(e.y ?? 0) + Number(e.height ?? 0))
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 }
}

/** Board tool names, for the chat's display. */
export const boardToolTitles = Object.fromEntries(Object.entries(BOARD_TOOLS).map(([k, v]) => [k, v.title])) as Record<BoardToolName, string>
