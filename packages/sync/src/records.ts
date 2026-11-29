import { z } from 'zod'
import { RecordId } from './protocol'

/**
 * What friday puts in a record's data, per kind. Only devices read these, except the board records: the server
 * reads those three to fill the account's board index.
 */

/** A scene element: its draw-order key and the element JSON exactly as friday.db has it. */
export const ELEMENT_KIND = 'el'
/** A fractional draw-order key (apps/desktop/src/shared/zorder.ts). */
export const ZKey = z.string().regex(/^[0-9A-Za-z]{0,511}[1-9A-Za-z]$/).brand<'ZKey'>()
export type ZKey = z.infer<typeof ZKey>
export interface ElementData { z: ZKey; el: string }

/** el is spliced in, not parsed: decodeElement returns the same string, so two devices can compare by equality. */
export function encodeElement(e: ElementData): string {
  return `{"z":${JSON.stringify(e.z)},"el":${e.el}}`
}

const ELEMENT_HEAD = /^\{"z":"([0-9A-Za-z]{1,512})","el":/

/** null: not an element this build can read. */
export function decodeElement(data: string): ElementData | null {
  const head = ELEMENT_HEAD.exec(data)
  const z = ZKey.safeParse(head?.[1])
  if (!head || !z.success || !data.endsWith('}')) return null
  const el = data.slice(head[0].length, -1)
  try {
    const value: unknown = JSON.parse(el)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? { z: z.data, el } : null
  } catch {
    return null
  }
}

/** The board's own registers. Separate records, so a rename on one device and a trash on another both land. */
export const BOARD_KIND = 'board'
export const BOARD_TITLE = 'title'
export const BOARD_TRASH = 'trash'
export const BOARD_CREATED = 'created'
export const BoardTitle = z.string().min(1).max(200)
/** When the board went to the trash, epoch ms; null: not in the trash. */
export const BoardTrash = z.number().int().min(0).nullable()
export const BoardCreated = z.number().int().min(0)

/**
 * A board's chat (docs/sync.md section 4): six more kinds, one row of friday.db each. Only the columns another device
 * can use are here. encodeChat builds the data the same way every time, so two devices compare a row by string
 * equality, and cuts long fields so a row always fits one record. decodeChat returns null for data it cannot read.
 */
export const SESSION_KIND = 'session'
export const MESSAGE_KIND = 'message'
export const RUN_KIND = 'run'
export const TOOL_KIND = 'tool'
export const CARD_KIND = 'card'
export const LINK_KIND = 'link'

/** In UTF-16 code units of the encoded JSON. docs/sync.md 4.3 says why each is what it is. */
export const CHAT_LIMITS = {
  /** One chat record's data. Escaped again in a push body (at most 6 bytes a unit) it stays under 1.5 MiB. */
  record: 256 * 1024,
  text: 192 * 1024,
  output: 160 * 1024,
  input: 64 * 1024,
  result: 16 * 1024,
  anchor: 16 * 1024,
  title: 200,
  ids: 1000,
} as const

const Id = RecordId
const Ms = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const Title = z.string().max(CHAT_LIMITS.title)
const Status = z.string().min(1).max(32)
const Ids = z.array(z.string().max(512)).max(CHAT_LIMITS.ids)
const Coord = z.number().nullable()

export const SessionData = z.object({ kind: z.enum(['coordinator', 'run']), parent: Id.nullable(), title: Title, at: Ms })
export const MessageData = z.object({
  session: Id, seq: z.number().int().min(0), role: z.enum(['user', 'assistant', 'system']), run: Id.nullable(), at: Ms, text: z.string(), selection: Ids,
})
/** result: the run's result column as JSON text (usage, model, error, role). */
export const RunData = z.object({
  session: Id, parent: Id.nullable(), ordinal: z.number().int(), kind: z.enum(['turn', 'subagent']), title: Title, status: Status,
  at: Ms, started: Ms.nullable(), ended: Ms.nullable(), result: z.string().nullable(), card: Id.nullable(),
})
/** input and output: JSON text, as friday.db keeps them. */
export const ToolData = z.object({
  run: Id, message: Id.nullable(), name: Title.min(1), status: Status, input: z.string(), output: z.string().nullable(), started: Ms, ended: Ms.nullable(),
})
/** dismissed: when it was hidden, epoch ms. named: how many replies its name has read. */
export const CardData = z.object({
  anchor: Ids, x: Coord, y: Coord, w: Coord, h: Coord, scale: Coord, dismissed: Ms.nullable(), at: Ms, name: Title.nullable(), named: z.number().int().min(0),
})
const End = z.object({ kind: z.string().min(1).max(32), id: Id })
/** anchor: what the target looked like, as JSON text. */
export const LinkData = z.object({ from: End, to: End, role: Title, anchor: z.string().nullable(), at: Ms })

export const CHAT_DATA = {
  [SESSION_KIND]: SessionData, [MESSAGE_KIND]: MessageData, [RUN_KIND]: RunData, [TOOL_KIND]: ToolData, [CARD_KIND]: CardData, [LINK_KIND]: LinkData,
}
export type ChatKind = keyof typeof CHAT_DATA
export type ChatData<K extends ChatKind = ChatKind> = z.infer<(typeof CHAT_DATA)[K]>
export const isChatKind = (kind: string): kind is ChatKind => Object.hasOwn(CHAT_DATA, kind)

/** The long fields of each kind, in the order they get room, with their limit. json: the field is JSON text. */
const LONG: { [K in ChatKind]: { key: keyof ChatData<K>; max: number; json: boolean }[] } = {
  [SESSION_KIND]: [],
  [MESSAGE_KIND]: [{ key: 'text', max: CHAT_LIMITS.text, json: false }],
  [RUN_KIND]: [{ key: 'result', max: CHAT_LIMITS.result, json: true }],
  [TOOL_KIND]: [{ key: 'input', max: CHAT_LIMITS.input, json: true }, { key: 'output', max: CHAT_LIMITS.output, json: true }],
  [CARD_KIND]: [],
  [LINK_KIND]: [{ key: 'anchor', max: CHAT_LIMITS.anchor, json: true }],
}

/** What ends a field cut to sync. n: its length on the device that wrote it. */
export const cutMark = (n: number) => `\n\n[cut to sync: ${n} characters on the device that wrote it]`

/**
 * s, or its start and cutMark, whichever is the longest that takes at most max units encoded. A JSON text that is cut
 * becomes a JSON string, so it stays JSON.
 */
function fit(s: string, max: number, json: boolean): { value: string; cut: boolean } {
  if (JSON.stringify(s).length <= max) return { value: s, cut: false }
  const at = (n: number) => {
    const head = s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '') + cutMark(s.length)
    return json ? JSON.stringify(head) : head
  }
  let lo = 0, hi = s.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (JSON.stringify(at(mid)).length <= max) lo = mid
    else hi = mid - 1
  }
  return { value: at(lo), cut: true }
}

/**
 * The record data of one chat row: keys in the schema's order, titles shortened, long fields cut to their limit and to
 * what the record has room for. null: the row cannot be a record (an id over RecordId's length, or a value its kind
 * does not allow); it stays on its device.
 */
export function encodeChat<K extends ChatKind>(kind: K, row: ChatData<K>): { data: string; cut: boolean } | null {
  const schema = CHAT_DATA[kind] as z.ZodObject
  const value: Record<string, unknown> = {}
  for (const key of Object.keys(schema.shape)) value[key] = (row as Record<string, unknown>)[key]
  for (const key of ['title', 'name', 'role'] as const) if (typeof value[key] === 'string' && kind !== MESSAGE_KIND) value[key] = (value[key] as string).slice(0, CHAT_LIMITS.title)
  const long = LONG[kind] as { key: string; max: number; json: boolean }[]
  const full = Object.fromEntries(long.map((f) => [f.key, value[f.key]]))
  for (const f of long) if (typeof value[f.key] === 'string') value[f.key] = ''
  let room = CHAT_LIMITS.record - JSON.stringify(value).length
  let cut = false
  for (const f of long) {
    const s = full[f.key]
    if (typeof s !== 'string') continue
    const v = fit(s, Math.max(0, Math.min(f.max, room + 2)), f.json)
    value[f.key] = v.value
    cut ||= v.cut
    room -= JSON.stringify(v.value).length - 2
  }
  if (!schema.safeParse(value).success) return null
  const data = JSON.stringify(value)
  return data.length <= CHAT_LIMITS.record ? { data, cut } : null
}

export function decodeChat<K extends ChatKind>(kind: K, data: string): ChatData<K> | null {
  try {
    const v = CHAT_DATA[kind].safeParse(JSON.parse(data))
    return v.success ? (v.data as ChatData<K>) : null
  } catch {
    return null
  }
}

/**
 * A scratch notebook's current version (docs/sync.md 3.2), one record per notebook on the board that shows it. The
 * content is the file <sha256>.ipynb, sent before the record, so a record never names content the server lacks for
 * long. title lets another device name its file without reading the content. A newer build may add fields; this one
 * reads the two it knows.
 */
export const NOTEBOOK_KIND = 'nb'
export const NotebookVersion = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), title: z.string().min(1).max(200) })
export type NotebookVersion = z.infer<typeof NotebookVersion>

export function encodeNotebook(v: NotebookVersion): string {
  return JSON.stringify({ sha256: v.sha256, title: v.title })
}

/** null: not a notebook version this build can read. */
export function decodeNotebook(data: string): NotebookVersion | null {
  try {
    return NotebookVersion.safeParse(JSON.parse(data)).data ?? null
  } catch {
    return null
  }
}
