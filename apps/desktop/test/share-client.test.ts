// Sharing v2's calls from the app to friday-api (docs/share-v2.md): what each one sends, and what the Share card gets back.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { encodeElement, encodeNotebook, PROTOCOL, PROTOCOL_HEADER, ZKey } from '@friday/sync'
import { BoardStore } from '../src/main/boards/store'
import { ShareService, type ShareDeps } from '../src/main/share'
import type { NotebookHost } from '../src/main/sync/notebooks'

const john = { id: 'u-john', name: 'John Nguyen', email: 'john@jxhn.xyz', image: null }
const maya = { id: 'u-maya', name: 'Maya Chen', email: 'maya@lumen.co', image: null }
const people = { role: 'owner', owner: john, members: [maya], invites: [{ email: 'leo@lumen.co', invitedAt: 5 }], url: 'https://friday.test/b/b1', joinByLink: false, joinUrl: null }
const live = { kind: 'live', id: 'k7Qm2xVpR4ab', url: 'https://friday.test/s/k7Qm2xVpR4ab' }

function service(answer: (method: string, path: string) => Response, over: Partial<ShareDeps> = {}) {
  const sent: string[] = []
  const headers: Headers[] = []
  const steps: string[] = []
  const bodies: unknown[] = []
  const s = new ShareService({
    api: 'https://friday.test',
    fetch: async (url, init) => {
      const line = (init?.method ?? 'GET') + ' ' + url.pathname
      sent.push(line)
      steps.push('fetch')
      headers.push(new Headers(init?.headers))
      bodies.push(init?.body)
      return answer(init?.method ?? 'GET', url.pathname)
    },
    token: async () => 't1',
    flush: async () => { steps.push('flush') },
    left: async () => { steps.push('left') },
    filesRoot: '/nowhere',
    store: () => { throw new Error('no store in this test') },
    notebooks: () => { throw new Error('no notebooks in this test') },
    open: () => {},
    opened: () => {},
    failed: () => {},
    ...over,
  })
  return { s, sent, headers, steps, bodies }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('ShareService, sharing v2', () => {
  it('reads the people of a board with the token and the protocol', async () => {
    const { s, sent, headers } = service(() => json(people))
    expect(await s.people('b1')).toEqual({ ok: true, value: people })
    expect(sent).toEqual(['GET /v1/boards/b1/people'])
    expect([headers[0].get('authorization'), headers[0].get(PROTOCOL_HEADER)]).toEqual(['Bearer t1', String(PROTOCOL)])
  })

  it('invites and removes by the email as one address, however it was typed', async () => {
    const { s, sent } = service(() => json(people))
    expect(await s.invite({ boardId: 'b1', email: ' Leo@Lumen.co ' })).toEqual({ ok: true, value: people })
    expect(await s.remove({ boardId: 'b1', email: 'LEO@lumen.co' })).toEqual({ ok: true, value: people })
    expect(sent).toEqual(['PUT /v1/boards/b1/people/leo%40lumen.co', 'DELETE /v1/boards/b1/people/leo%40lumen.co'])
  })

  it('does not send what is not an email address', async () => {
    const { s, sent } = service(() => json(people))
    expect(await s.invite({ boardId: 'b1', email: 'leo' })).toEqual({ ok: false, error: 'That is not an email address.', code: 'refused' })
    expect(await s.remove({ boardId: 'b1', email: 'me' })).toMatchObject({ ok: false, code: 'refused' })
    expect(sent).toEqual([])
  })

  it('leaves a board, then the board goes from this device', async () => {
    const { s, sent, steps } = service(() => new Response(null, { status: 204 }))
    expect(await s.leave('b1')).toEqual({ ok: true, value: null })
    expect(sent).toEqual(['DELETE /v1/boards/b1/people/me'])
    expect(steps).toEqual(['fetch', 'left'])
  })

  it('does not sync after a leave the server refused', async () => {
    const { s, steps } = service(() => json({ error: { code: 'forbidden', message: 'the owner cannot leave' } }, 403))
    expect(await s.leave('b1')).toEqual({ ok: false, error: 'The owner cannot leave.', code: 'refused' })
    expect(steps).toEqual(['fetch'])
  })

  it('turns "Anyone with the link can join" on and off, and sends only the switch', async () => {
    const { s, sent, bodies } = service(() => json({ ...people, joinByLink: true }))
    expect(await s.setJoinByLink({ boardId: 'b1', on: true })).toEqual({ ok: true, value: { ...people, joinByLink: true } })
    await s.setJoinByLink({ boardId: 'b1', on: false })
    expect(sent).toEqual(['PUT /v1/boards/b1/people', 'PUT /v1/boards/b1/people'])
    expect(bodies).toEqual(['{"joinByLink":true}', '{"joinByLink":false}'])
  })

  it('resets the join link with only the reset in the body', async () => {
    const joined = { ...people, joinByLink: true, joinUrl: 'https://friday.test/b/b1#k=0123456789abcdefABCDEF' }
    const { s, sent, bodies } = service(() => json(joined))
    expect(await s.resetBoardLink('b1')).toEqual({ ok: true, value: joined })
    expect(sent).toEqual(['PUT /v1/boards/b1/people'])
    expect(bodies).toEqual(['{"resetJoinKey":true}'])
  })

  it('reads the link of a board: a live one, a stored one from 0.20.0, or none', async () => {
    const stored = { ...live, kind: 'stored', storedAt: 9, expiresAt: null }
    for (const link of [live, stored, null]) expect(await service(() => json({ link })).s.link('b1')).toEqual({ ok: true, value: link })
  })

  it('makes the link only after this device sent its edits', async () => {
    const { s, sent, steps } = service(() => json({ link: live }))
    expect(await s.makeLink('b1')).toEqual({ ok: true, value: live })
    expect(sent).toEqual(['PUT /v1/boards/b1/link'])
    expect(steps).toEqual(['flush', 'fetch'])
  })

  it('stops the link, and a board with no link is not an error', async () => {
    const { s, sent } = service(() => json({ link: null }))
    expect(await s.stopLink('b1')).toEqual({ ok: true, value: null })
    expect(sent).toEqual(['DELETE /v1/boards/b1/link'])
  })

  it('says to sign in when there is no account, and reports a server that is not ready as one to try again', async () => {
    expect(await service(() => json(people), { token: async () => null }).s.people('b1')).toMatchObject({ ok: false, code: 'signed-out' })
    expect(await service(() => json({ error: { code: 'not-found', message: 'this part of sharing is not built yet' } }, 501)).s.makeLink('b1')).toMatchObject({ ok: false, code: 'offline' })
    expect(await service(() => json({ error: { code: 'rate-limited', message: 'too many invites this hour' } }, 429)).s.invite({ boardId: 'b1', email: 'a@b.co' }))
      .toEqual({ ok: false, error: 'Too many invites this hour.', code: 'refused' })
  })
})

describe('ShareService.importLink, an offline link opened in friday', () => {
  const dir = mkdtempSync(join(tmpdir(), 'friday-import-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const id = 'k7Qm2xVpR4ab'
  const bytes = (s: string) => new TextEncoder().encode(s)
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
  const image = bytes('png bytes'), notebook = bytes('{"cells":[],"nbformat":4}')
  const imageName = sha(image) + '.png', badName = 'f'.repeat(64) + '.png'
  const el = (id: string, z: string, body: Record<string, unknown>) => encodeElement({ z: ZKey.parse(z), el: JSON.stringify({ id, ...body }) })
  const records = [
    { kind: 'board', id: 'title', rev: 1, deleted: false, data: '"friday architecture"' },
    { kind: 'el', id: 'box', rev: 1, deleted: false, data: el('box', 'a1', { type: 'rectangle' }) },
    { kind: 'el', id: 'pic', rev: 2, deleted: false, data: el('pic', 'a2', { type: 'image', fileId: imageName.slice(0, 64) }) },
    { kind: 'el', id: 'nb', rev: 2, deleted: false, data: el('nb', 'a3', { type: 'notebook', notebookId: 'n1', title: 'latency' }) },
    { kind: 'nb', id: 'n1', rev: 3, deleted: false, data: encodeNotebook({ sha256: sha(notebook), title: 'latency' }) },
    { kind: 'session', id: 's1', rev: 3, deleted: false, data: JSON.stringify({ kind: 'coordinator', parent: null, title: '', at: 1 }) },
  ]
  const view = (kind: 'live' | 'stored') => ({ id, kind, title: 'friday architecture', ownerName: 'John Nguyen', rev: 3, files: [imageName, badName] })

  function reader(kind: 'live' | 'stored', over: Partial<ShareDeps> = {}) {
    const store = new BoardStore(join(dir, kind + '-' + Math.random() + '.db'))
    const got: { opened: unknown[]; failed: string[]; open: unknown[]; received: { id: string; text: string; title: string }[]; sent: string[] } = { opened: [], failed: [], open: [], received: [], sent: [] }
    const host = { scratchFolder: () => join(dir, 'scratch'), store: { receive: async (nid: string, text: string, at: { title: string }) => { got.received.push({ id: nid, text, title: at.title }) } } } as unknown as NotebookHost
    const filesRoot = join(dir, 'files-' + Math.random())
    const s = new ShareService({
      api: 'https://friday.test',
      fetch: async (url) => {
        const path = url.pathname + url.search
        got.sent.push(path)
        if (path === '/v1/s/' + id) return json({ ...view(kind), elements: [JSON.stringify({ id: 'box', type: 'rectangle' }), JSON.stringify({ id: 'nb', type: 'notebook' })] })
        if (path === `/v1/s/${id}/pull?after=0`) return json({ epoch: 'epoch-0001', rev: 3, next: 2, more: true, records: records.slice(0, 4) })
        if (path === `/v1/s/${id}/pull?after=2`) return json({ epoch: 'epoch-0001', rev: 3, next: 3, more: false, records: records.slice(4) })
        if (path === `/v1/s/${id}/f/${imageName}`) return new Response(image)
        if (path === `/v1/s/${id}/f/${badName}`) return new Response(bytes('not what the name says'))
        if (path === `/v1/s/${id}/f/${sha(notebook)}.ipynb`) return new Response(notebook)
        return json({ error: { code: 'not-found', message: 'no' } }, 404)
      },
      token: async () => 't1',
      flush: async () => {},
      left: async () => {},
      filesRoot,
      store: () => store,
      notebooks: () => host,
      open: (f) => got.open.push(f),
      opened: (c) => got.opened.push(c),
      failed: (m) => got.failed.push(m),
      ...over,
    })
    return { s, store, got, filesRoot }
  }

  it('a live link: reads every page, checks the files against their names, writes the board and its notebook, then says so', async () => {
    const { s, store, got, filesRoot } = reader('live')
    expect(await s.importLink('friday://import?snapshot=' + id)).toBe(true)
    expect(got.failed).toEqual([])
    expect(got.sent.slice(0, 3)).toEqual(['/v1/s/' + id, `/v1/s/${id}/pull?after=0`, `/v1/s/${id}/pull?after=2`])
    const [opened] = got.opened as { boardId: string; title: string; ownerName: string }[]
    expect(opened).toMatchObject({ title: 'friday architecture', ownerName: 'John Nguyen' })
    expect(store.get(opened.boardId)).toMatchObject({ elementCount: 3, title: 'friday architecture' })
    expect((store.db.prepare('SELECT count(*) AS n FROM sessions WHERE board_id = ?').get(opened.boardId) as { n: number }).n).toBe(1)
    expect(readFileSync(join(filesRoot, imageName))).toEqual(Buffer.from(image))
    expect(existsSync(join(filesRoot, badName)), 'bytes that do not match their name are not kept').toBe(false)
    const nb = JSON.parse((store.db.prepare("SELECT data FROM elements WHERE board_id = ? AND id = 'nb'").get(opened.boardId) as { data: string }).data)
    expect(got.received).toEqual([{ id: nb.notebookId, text: new TextDecoder().decode(notebook), title: 'latency' }])
    expect(got.open).toEqual([])
  })

  it('a stored link (friday 0.20.0): no pull, the shapes open as a .friday file without the notebook', async () => {
    const { s, got } = reader('stored')
    await s.importLink('friday://import?snapshot=' + id)
    expect(got.sent.some((p) => p.includes('/pull'))).toBe(false)
    expect(got.opened).toEqual([])
    expect(got.open).toHaveLength(1)
    expect(JSON.parse((got.open[0] as { text: string }).text).elements).toEqual([{ id: 'box', type: 'rectangle' }])
  })

  it('signed out, it asks to sign in; a stopped link says why; anything else is not a link', async () => {
    const out = reader('live', { token: async () => null })
    await out.s.importLink('friday://import?snapshot=' + id)
    expect([out.got.failed, out.got.sent]).toEqual([['Sign in to friday to open this board.'], []])
    const gone = reader('live')
    await gone.s.importLink('friday://import?snapshot=AAAAAAAAAAAA')
    expect(gone.got.failed).toEqual(['No.'])
    expect(await gone.s.importLink('friday://auth?code=1')).toBe(false)
  })
})
