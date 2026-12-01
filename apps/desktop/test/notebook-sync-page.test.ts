// The page's notebook toast (docs/sync.md 3.2): when main kept this device's version of a notebook beside the
// winner, the open board says so once; another board's copy, or any other change, says nothing.
import { describe, expect, it } from 'vitest'
import type { SceneEvent } from '../src/bridge/types'
import { startSyncPage, type SyncPage } from '../src/renderer/boards/syncPage'

function page() {
  const said: string[] = []
  let external: (e: SceneEvent) => void = () => {}
  const sync = { id: 'b1' as string | null, onLost: null }
  const desktop = {
    boards: { onExternalChange: (fn: (e: SceneEvent) => void) => { external = fn; return () => {} }, onShow: () => () => {}, list: async () => ({ boards: [], trash: [] }) },
    sync: { onConflict: () => () => {}, onFile: () => () => {}, onRemoved: () => () => {}, restore: async () => true },
    projects: { onChanged: () => () => {} },
  }
  startSyncPage({ desktop, editor: {}, sync, say: (m: string) => said.push(m), hush: () => {}, open: async () => {} } as unknown as SyncPage)
  return { said, send: (e: Partial<SceneEvent>) => external({ boardId: 'b1', rev: 2, put: [], del: [], runId: null, label: '', from: 'sync', ...e }) }
}

describe('the notebook toast', () => {
  it('names the notebook whose other version won, on the open board only', () => {
    const p = page()
    p.send({ kept: 'Fit' })
    p.send({ boardId: 'b2', kept: 'Other' })
    p.send({})
    expect(p.said).toEqual(['“\u2068Fit\u2069” was changed on another device. Your version is beside it.'])
  })
})
