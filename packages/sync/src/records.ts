import { z } from 'zod'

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
