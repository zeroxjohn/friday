import { env } from 'cloudflare:workers'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { encodeElement, LibraryResponse, LIMITS, PROTOCOL, PROTOCOL_HEADER, PullResponse, PushResponse, SyncError, ZKey } from '@friday/sync'
import type { Op, StoredRecord } from '@friday/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accounts, cloudBoard, shape } from './share-helpers'
import { bearer, browserSignIn, call, desktopSignIn } from './sign-in'

afterEach(() => vi.restoreAllMocks())

const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
const newBoardId = () => Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
const command = () => crypto.randomUUID()
const el = (id: string, base: number, label: string) =>
  ({ kind: 'el', id, base, deleted: false, data: encodeElement({ z: ZKey.parse('a1'), el: JSON.stringify({ id, label }) }) }) as Op
const reg = (id: 'title' | 'trash' | 'created', base: number, value: unknown) => ({ kind: 'board', id, base, deleted: false, data: JSON.stringify(value) }) as Op

/** One signed-in device, talking to the sync routes the way the desktop engine will. */
function client(token: string) {
  const headers = (extra: Record<string, string> = {}) => ({ ...bearer(token), ...PROTO, ...extra })
  return {
    pushRaw: (board: string, body: string, extra: Record<string, string> = {}) =>
      call(`/v1/boards/${board}/push`, { method: 'POST', headers: headers({ 'content-type': 'application/json', ...extra }), body }),
    pullRaw: (board: string, after: string) => call(`/v1/boards/${board}/pull?after=${after}`, { headers: headers() }),
    async push(board: string, ops: Op[], commandId = command()) {
      const r = await this.pushRaw(board, JSON.stringify({ commandId, ops }))
      expect(r.status).toBe(200)
      expect(r.headers.get('cache-control')).toBe('no-store')
      return PushResponse.parse(await r.json())
    },
    async pull(board: string, after: number) {
      const r = await this.pullRaw(board, String(after))
      expect(r.status).toBe(200)
      return PullResponse.parse(await r.json())
    },
    async library() {
      const r = await call('/v1/library', { headers: headers() })
      expect(r.status).toBe(200)
      return LibraryResponse.parse(await r.json())
    },
  }
}

async function account(name: string, devices = 1) {
  const cookie = await browserSignIn(`${name}-${crypto.randomUUID()}@example.com`)
  const signedIn = []
  for (let i = 0; i < devices; i++) signedIn.push(await desktopSignIn(cookie))
  return { userId: signedIn[0].user.id, devices: signedIn.map((t) => client(t.accessToken)), tokens: signedIn.map((t) => t.accessToken) }
}

/** The board's Durable Object, by the name the Worker gives it (DESIGN.md section 3). */
const boardObject = (userId: string, boardId: string) => env.BOARD.getByName(`${userId}/${boardId}`)

async function expectError(r: Response, status: number, code: SyncError['error']['code']) {
  expect(r.status).toBe(status)
  expect(r.headers.get('cache-control')).toBe('no-store')
  expect(SyncError.parse(await r.json()).error.code).toBe(code)
}

describe('push and pull', () => {
  it('runs the worked example from DESIGN.md section 1 with two devices of one user', async () => {
    const { userId, devices: [m, s] } = await account('example', 2)
    const by = userId as StoredRecord['by']
    const b = newBoardId()
    for (let rev = 1; rev <= 41; rev++) {
      const ops = rev === 30 ? [el('box', 0, 'Box')] : [el(`filler-${rev}`, 0, 'filler')]
      expect((await s.push(b, ops)).rev).toBe(rev)
    }
    let cursor = 0
    for (let more = true; more;) {
      const page = await m.pull(b, cursor)
      ;({ next: cursor, more } = page)
    }
    expect(cursor).toBe(41)

    const renamed = el('box', 30, 'Renamed')
    expect(await s.push(b, [renamed])).toMatchObject({ prev: 41, rev: 42, applied: [{ kind: 'el', id: 'box' }], refused: [] })

    const c1 = command()
    const moved = el('box', 30, 'Box, moved')
    const arrow = el('arrow', 0, 'Arrow')
    const answer = await m.push(b, [moved, arrow], c1)
    const storedBox: StoredRecord = { kind: 'el', id: 'box', rev: 42 as StoredRecord['rev'], deleted: false, data: renamed.data, by }
    expect(answer).toEqual({ epoch: answer.epoch, prev: 42, rev: 43, applied: [{ kind: 'el', id: 'arrow' }], refused: [storedBox] })

    const mPull = await m.pull(b, 41)
    expect(mPull).toEqual({ epoch: answer.epoch, rev: 43, next: 43, more: false, records: [storedBox, { kind: 'el', id: 'arrow', rev: 43, deleted: false, data: arrow.data, by }] })
    expect((await s.pull(b, 42)).records).toEqual([{ kind: 'el', id: 'arrow', rev: 43, deleted: false, data: arrow.data, by }])

    expect(await m.push(b, [moved, arrow], c1)).toEqual(answer)
    expect((await m.pull(b, 42)).rev).toBe(43)
  })

  it('answers the same push sent twice the same, and writes it once', async () => {
    const { devices: [d] } = await account('twice')
    const b = newBoardId()
    const commandId = command()
    const ops = [reg('title', 0, 'Twice'), el('a', 0, 'A')]
    const first = await d.push(b, ops, commandId)
    expect(first).toMatchObject({ prev: 0, rev: 1, refused: [] })
    expect(await d.push(b, ops, commandId)).toEqual(first)
    const all = await d.pull(b, 0)
    expect(all.rev).toBe(1)
    expect(all.records.map((r) => [r.kind, r.id, r.rev])).toEqual([['board', 'title', 1], ['el', 'a', 1]])
  })

  it('pulls a board larger than one page completely, over several calls', async () => {
    const { devices: [d] } = await account('pages')
    const b = newBoardId()
    const big = 'x'.repeat(LIMITS.dataLength)
    for (let i = 1; i <= 5; i++) await d.push(b, [{ kind: 'el', id: `big-${i}`, base: 0, deleted: false, data: big } as Op])
    const seen: string[] = []
    let calls = 0
    for (let cursor = 0, more = true; more; calls++) {
      const page = await d.pull(b, cursor)
      expect(page.records.every((r) => r.rev > cursor && r.rev <= page.next && r.data === big)).toBe(true)
      seen.push(...page.records.map((r) => r.id))
      ;({ next: cursor, more } = page)
    }
    expect(calls).toBeGreaterThan(1)
    expect(seen.sort()).toEqual(['big-1', 'big-2', 'big-3', 'big-4', 'big-5'])
  })
})

describe('the boundary', () => {
  it('refuses bad requests with a SyncError and writes nothing', async () => {
    const { devices: [d], tokens: [token] } = await account('bounds')
    const b = newBoardId()
    const good = JSON.stringify({ commandId: command(), ops: [el('a', 0, 'A')] })

    await expectError(await call(`/v1/boards/${b}/push`, { method: 'POST', headers: PROTO, body: good }), 401, 'unauthorized')
    await expectError(await call(`/v1/boards/${b}/pull?after=0`, { headers: { ...PROTO, ...bearer('not.a.jwt') } }), 401, 'unauthorized')
    await expectError(await call('/v1/library', { headers: PROTO }), 401, 'unauthorized')

    await expectError(await call(`/v1/boards/${b}/push`, { method: 'POST', headers: bearer(token), body: good }), 426, 'upgrade-required')
    await expectError(await call('/v1/library', { headers: bearer(token) }), 426, 'upgrade-required')
    await expectError(await d.pushRaw(b, good, { [PROTOCOL_HEADER]: String(PROTOCOL - 1) }), 426, 'upgrade-required')
    await expectError(await d.pushRaw(b, good, { [PROTOCOL_HEADER]: String(PROTOCOL + 1) }), 400, 'bad-request')
    await expectError(await d.pushRaw(b, good, { [PROTOCOL_HEADER]: 'one' }), 400, 'bad-request')

    // Under the limit in characters, over it in bytes: the Worker measures bytes.
    const heavy = JSON.stringify({ commandId: command(), ops: [{ ...el('a', 0, 'A'), data: 'é'.repeat(LIMITS.pushBytes / 2 + 1) }] })
    expect(heavy.length).toBeLessThan(LIMITS.pushBytes)
    await expectError(await d.pushRaw(b, heavy), 413, 'too-large')

    await expectError(await d.pushRaw(b, '{"commandId":'), 400, 'bad-request')
    // Valid JSON once the 0xff byte became U+FFFD: only a strict UTF-8 decode refuses it.
    const notUtf8 = new TextEncoder().encode(JSON.stringify({ commandId: command(), ops: [{ ...el('a', 0, 'A'), data: '~' }] })).map((c) => (c === 0x7e ? 0xff : c))
    await expectError(await call(`/v1/boards/${b}/push`, { method: 'POST', headers: { ...bearer(token), ...PROTO }, body: notUtf8 }), 400, 'bad-request')
    for (const base of [-1, 1.5, '3'])
      await expectError(await d.pushRaw(b, JSON.stringify({ commandId: command(), ops: [el('b', 0, 'B'), { ...el('a', 0, 'A'), base }] })), 400, 'bad-request')
    await expectError(await d.pushRaw(b, JSON.stringify({ commandId: command(), ops: [] })), 400, 'bad-request')
    for (const bad of ['Not-A-Board', 'a'.repeat(41), 'a%20b'])
      await expectError(await d.pushRaw(bad, good), 400, 'bad-request')
    await expectError(await d.pullRaw('UPPER', '0'), 400, 'bad-request')
    for (const after of ['', '-1', 'x', '1e3'])
      await expectError(await d.pullRaw(b, after), 400, 'bad-request')

    expect(await d.pull(b, 0)).toMatchObject({ rev: 0, next: 0, more: false, records: [] })
  })
})

describe('accounts', () => {
  it('keeps two users on the same board id apart, in pull and in the library', async () => {
    const ada = await account('ada')
    const bob = await account('bob')
    const b = newBoardId()
    await ada.devices[0].push(b, [reg('title', 0, 'Ada board'), el('a', 0, 'from Ada')])
    await bob.devices[0].push(b, [reg('title', 0, 'Bob board')])
    await bob.devices[0].push(b, [el('b', 0, 'from Bob')])

    const adaRecords = (await ada.devices[0].pull(b, 0)).records
    expect(adaRecords.map((r) => [r.id, r.data])).toEqual([['title', '"Ada board"'], ['a', el('a', 0, 'from Ada').data]])
    const bobPull = await bob.devices[0].pull(b, 0)
    expect(bobPull.rev).toBe(2)
    expect(bobPull.records.map((r) => r.id)).toEqual(['title', 'b'])

    expect(await runDurableObjectAlarm(boardObject(ada.userId, b))).toBe(true)
    expect(await runDurableObjectAlarm(boardObject(bob.userId, b))).toBe(true)
    expect(await ada.devices[0].library()).toMatchObject({ userId: ada.userId, boards: [{ id: b, title: 'Ada board', rev: 1 }] })
    expect(await bob.devices[0].library()).toMatchObject({ userId: bob.userId, boards: [{ id: b, title: 'Bob board', rev: 2 }] })
    expect((await ada.devices[0].library()).boards).toHaveLength(1)
  })
})

describe('the library index', () => {
  it('shows a board only after its alarm, with its title, rev and trash state, and follows later pushes', async () => {
    const { userId, devices: [d] } = await account('library')
    const b = newBoardId()
    const before = Date.now()
    await d.push(b, [reg('title', 0, 'Plans'), reg('created', 0, 1_700_000_000_000), el('a', 0, 'A')])
    const after = Date.now()
    expect((await d.library()).boards).toEqual([])
    const alarm = await runInDurableObject(boardObject(userId, b), (_, state) => state.storage.getAlarm())
    expect(alarm).toBeGreaterThanOrEqual(before + 5_000)
    expect(alarm).toBeLessThanOrEqual(Date.now() + 5_000)

    expect(await runDurableObjectAlarm(boardObject(userId, b))).toBe(true)
    const [row] = (await d.library()).boards
    expect(row).toMatchObject({ id: b, title: 'Plans', rev: 1, createdAt: 1_700_000_000_000, deletedAt: null })
    expect(row.updatedAt).toBeGreaterThanOrEqual(before)
    expect(row.updatedAt).toBeLessThanOrEqual(after)

    const trashedAt = Date.now()
    await d.push(b, [reg('title', 1, 'Old plans'), reg('trash', 0, trashedAt)])
    expect((await d.library()).boards[0]).toMatchObject({ title: 'Plans', rev: 1 })
    expect(await runDurableObjectAlarm(boardObject(userId, b))).toBe(true)
    expect((await d.library()).boards).toMatchObject([{ id: b, title: 'Old plans', rev: 2, deletedAt: trashedAt }])

    expect((await d.push(b, [reg('title', 1, 'Lost')])).refused).toHaveLength(1)
    expect(await runDurableObjectAlarm(boardObject(userId, b))).toBe(false)

    const untitled = newBoardId()
    await d.push(untitled, [el('a', 0, 'A')])
    expect(await runDurableObjectAlarm(boardObject(userId, untitled))).toBe(true)
    expect((await d.library()).boards.map((r) => r.id)).toEqual([b])
  })

  it('sets the alarm again 60 s out when the D1 write fails, and writes the row on the next run', async () => {
    const { userId, devices: [d] } = await account('d1-down')
    const b = newBoardId()
    await d.push(b, [reg('title', 0, 'Retry me')])
    const stub = boardObject(userId, b)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await env.DB.exec('alter table board rename to board_away')
    try {
      expect(await runDurableObjectAlarm(stub)).toBe(true)
    } finally {
      await env.DB.exec('alter table board_away rename to board')
    }
    const next = await runInDurableObject(stub, (_, state) => state.storage.getAlarm())
    expect(next).toBeGreaterThan(Date.now() + 55_000)
    expect(next).toBeLessThanOrEqual(Date.now() + 60_000)
    expect(errors).toHaveBeenCalled()
    expect((await d.library()).boards).toEqual([])

    expect(await runDurableObjectAlarm(stub)).toBe(true)
    expect((await d.library()).boards).toMatchObject([{ id: b, title: 'Retry me', rev: 1 }])
    expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBeNull()
  })
})

describe('a shared board', () => {
  it('answers 404 to a stranger\'s push and pull, and reaches the owner\'s board for a member', async () => {
    const [john, maya, zoe] = await accounts('john', 'maya', 'zoe')
    const b = await cloudBoard(john)
    await john.people('PUT', b, maya.email)
    await maya.library()
    await expectError(await zoe.push(b, [shape('mine')]), 404, 'not-found')
    await expectError(await zoe.send('GET', '/v1/boards/' + b + '/pull?after=0'), 404, 'not-found')
    expect((await maya.push(b, [shape('arrow')])).status).toBe(200)
    expect((await john.pull(b)).records.map((r) => r.id)).toContain('arrow')
  })

  it('refuses a member\'s trash and gives back the stored record; the owner\'s applies and the board leaves the member\'s library', async () => {
    const [john, maya] = await accounts('john', 'maya')
    const b = await cloudBoard(john)
    await john.people('PUT', b, maya.email)
    expect((await maya.library()).boards.some((r) => r.id === b)).toBe(true)
    const r = await maya.push(b, [reg('trash', 0, 9)])
    expect(PushResponse.parse(await r.json())).toMatchObject({ applied: [], refused: [{ kind: 'board', id: 'trash', rev: 0, deleted: true }] })
    expect((await john.pull(b)).records.some((x) => x.id === 'trash')).toBe(false)
    expect(PushResponse.parse(await (await john.push(b, [reg('trash', 0, 9)])).json()).applied).toEqual([{ kind: 'board', id: 'trash' }])
    await runDurableObjectAlarm(boardObject(john.userId, b))
    expect((await john.library()).boards.find((x) => x.id === b)?.deletedAt).toBe(9)
    expect((await maya.library()).boards.some((x) => x.id === b), 'a board its owner trashed').toBe(false)
  })
})
