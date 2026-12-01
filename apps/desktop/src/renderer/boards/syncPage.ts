import type { FridayDesktop } from '../../bridge/types'
import type { Editor } from '../canvas/editor'
import { retryImage } from '../canvas/images'
import type { BoardSync, Lost } from './sync'

/** What App gives the page's half of sync. */
export interface SyncPage {
  desktop: FridayDesktop
  editor: Editor
  sync: BoardSync
  say(msg: string, action?: { label: string; run: () => void }): void
  hush(): void
  open(id: string): Promise<void>
}

/**
 * What another device's version won over on one board: scene.conflict events main keeps (seqs), and the page's own
 * unsaved versions (lost). count is the shapes in both.
 */
interface Offer { boardId: string; count: number; seqs: number[]; lost: Lost[]; until: number }

/**
 * A board title inside a sentence: at most n characters (graphemes, so an emoji is never cut in half), and isolated,
 * so a right-to-left title keeps the rest of the sentence in order.
 */
export function inlineTitle(title: string, n: number) {
  const g = [...new Intl.Segmenter().segment(title)].map((s) => s.segment)
  return '\u2068' + (g.length > n ? g.slice(0, n - 1).join('') + '…' : title) + '\u2069'
}

/** How long App's say() shows a toast with an action. */
const ACTION_TOAST_MS = 6000

/**
 * The page's half of board sync (docs/sync.md section 3): the Restore toast when another device's version of shapes on
 * the open board won, the toast when its version of a notebook won (section 3.2), leaving the open board when another device moves it to the trash or this account is removed from it (docs/share-v2.md), and opening the board a friday://board/<id> link names. Loaded on its own chunk and started before the first board opens, so launch does not pay for it
 * and an offer made on that open is not missed.
 */
export function startSyncPage(p: SyncPage) {
  let offer: Offer | null = null
  // a second loss while the toast shows joins the first, so one Restore puts back everything the toast counts
  const add = (boardId: string, count: number, seqs: number[], lost: Lost[]) => {
    if (boardId !== p.sync.id) return
    const prev = offer?.boardId === boardId && performance.now() < offer.until ? offer : null
    const o: Offer = offer = {
      boardId, count: count + (prev?.count ?? 0), seqs: [...(prev?.seqs ?? []), ...seqs], lost: [...(prev?.lost ?? []), ...lost],
      until: performance.now() + ACTION_TOAST_MS,
    }
    p.say(`${o.count.toLocaleString()} shape${o.count === 1 ? ' was' : 's were'} changed on another device`, { label: 'Restore', run: () => void restore(o) })
  }
  const restore = async (o: Offer) => {
    p.hush()
    if (offer === o) offer = null
    for (const seq of o.seqs) await p.desktop.sync.restore(o.boardId, seq)
    if (!o.lost.length || o.boardId !== p.sync.id) return
    // the page's own versions go back as a normal edit, which saves and then syncs like any other
    const byId = new Map(p.editor.scene.elements.map((el) => [el.id, el]))
    for (const l of o.lost) {
      if (l.el) byId.set(l.id, l.el)
      else byId.delete(l.id)
    }
    p.editor.applyRemote([...byId.values()])
  }
  p.sync.onLost = (boardId, lost) => add(boardId, lost.length, [], lost)
  p.desktop.sync.onConflict((c) => add(c.boardId, c.count, [c.seq], []))
  p.desktop.sync.onFile(retryImage)
  // both devices changed a notebook: the other device's version won, and main put this device's beside it as a card
  p.desktop.boards.onExternalChange((e) => {
    if (e.kept && e.boardId === p.sync.id) p.say(`“${inlineTitle(e.kept, 40)}” was changed on another device. Your version is beside it.`)
  })
  // a friday://board/<id> link: main has the board in friday.db now
  p.desktop.boards.onShow((id) => { if (id !== p.sync.id) void p.open(id) })
  // a shared board this account is no longer on left friday.db; the open one is left as a trashed one is (App says who removed it)
  p.desktop.sync.onRemoved(async ({ boardId }) => {
    if (boardId !== p.sync.id) return
    p.sync.id = null
    const l = await p.desktop.boards.list()
    await p.open(l.boards[0]?.id ?? (await p.desktop.boards.create({})).id)
  })
  // main reloads the board list on projects.changed; when the open board is in the trash now, leave it as a local trash does
  p.desktop.projects.onChanged(async () => {
    const id = p.sync.id
    const l = await p.desktop.boards.list()
    const b = l.trash.find((x) => x.id === id)
    if (!b || p.sync.id !== id) return
    // a board in the trash takes no more writes, so the page stops saving to it before it opens the next one
    p.sync.id = null
    await p.open(l.boards[0]?.id ?? (await p.desktop.boards.create({})).id)
    p.say(`“${inlineTitle(b.title, 40)}” was moved to the trash on another device`)
  })
}
