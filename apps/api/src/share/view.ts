import { BOARD_KIND, BOARD_TITLE, decodeElement, ELEMENT_KIND } from '@friday/sync'
import type { BoardId, Rev } from '@friday/sync'
import type { Env } from '../env'
import { Refusal } from '../sync/http'

// A board read for a view-only page or a copy (docs/share-v2.md): what the offline link, the browser preview of a
// shared board and a friday 0.20.0 snapshot link all show.

const SHA = /^[0-9a-f]{64}$/

/**
 * The board as its cloud copy has it now: every live element in draw order, its title and rev. A notebook's path on the
 * owner's Mac is left out. The files, so the viewer can draw the board and Import a copy gets real files: each original
 * (a notebook's .ipynb excepted), its render copy, and the page each document card shows. Only files that the owner or
 * a member of the board has (boardFile in access.ts serves them), so a view never names a missing object.
 * userId: the board's owner.
 */
export async function readBoard(env: Env, userId: string, boardId: BoardId) {
  const stub = env.BOARD.getByName(`${userId}/${boardId}`)
  const owner = { userId, boardId }
  const live = new Map<string, { z: string; el: string }>()
  let title: string | null = null
  let rev = 0
  for (let after = 0 as Rev; ;) {
    const page = await stub.pull(owner, after)
    rev = page.rev
    for (const r of page.records) {
      if (r.kind === ELEMENT_KIND) {
        const d = r.deleted ? null : decodeElement(r.data)
        if (d) live.set(r.id, d)
        else live.delete(r.id)
      } else if (r.kind === BOARD_KIND && r.id === BOARD_TITLE && !r.deleted) title = JSON.parse(r.data) as string
    }
    if (!page.more) break
    after = page.next
  }
  if (rev === 0 || title === null) throw new Refusal(404, 'not-found', 'this board is not in the cloud yet: sign in and let it sync first')

  /** Per file the board draws: the page each document card shows, or 0 for an image. */
  const pages = new Map<string, Set<number>>()
  const elements = [...live.entries()]
    .sort(([ia, a], [ib, b]) => (a.z < b.z ? -1 : a.z > b.z ? 1 : ia < ib ? -1 : 1))
    .map(([, { el }]) => {
      const e = JSON.parse(el) as { type?: string; fileId?: unknown; page?: unknown; path?: unknown }
      if (typeof e.fileId === 'string' && SHA.test(e.fileId)) {
        const set = pages.get(e.fileId) ?? new Set()
        set.add(e.type === 'file' ? (typeof e.page === 'number' && e.page >= 1 ? Math.floor(e.page) : 1) : 0)
        pages.set(e.fileId, set)
      }
      if (e.type !== 'notebook' || e.path === undefined) return el
      delete e.path
      return JSON.stringify(e)
    })

  const { results } = await env.DB.prepare(
    `select distinct f.name from file f where substr(f.name, 1, 64) in (select value from json_each(?2)) and (f.user_id = ?1 or f.user_id in (
      select m.user_id from board_member m join board_share s on s.board_id = m.board_id where m.board_id = ?3 and s.owner_id = ?1
    ))`,
  ).bind(userId, JSON.stringify([...pages.keys()]), boardId).all<{ name: string }>()
  const files = results.map((r) => r.name).filter((n) => {
    const rest = n.slice(64)
    if (rest === '-render.webp') return true
    const page = /^-p(\d+)\.png$/.exec(rest)
    if (page) return pages.get(n.slice(0, 64))!.has(Number(page[1]))
    return rest.startsWith('.') && rest !== '.ipynb'
  }).sort()
  return { title, rev, elements, files }
}
