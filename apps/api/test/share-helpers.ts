import { env } from 'cloudflare:workers'
import { runDurableObjectAlarm } from 'cloudflare:test'
import { BoardId, encodeElement, FileName, LibraryResponse, PROTOCOL, PROTOCOL_HEADER, PullResponse, ZKey } from '@friday/sync'
import type { Op } from '@friday/sync'
import { expect } from 'vitest'
import { bearer, browserSignIn, call, desktopSignIn } from './sign-in'

// Accounts and boards for the sharing tests (people.test.ts, join.test.ts, and the shared-board cases of sync and files).

export const PROTO = { [PROTOCOL_HEADER]: String(PROTOCOL) }
export const newBoardId = () => BoardId.parse(Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36))
export const shape = (id: string, body: Record<string, unknown> = { type: 'rectangle' }, base = 0, deleted = false) =>
  ({ kind: 'el', id, base, deleted, data: encodeElement({ z: ZKey.parse('a1'), el: JSON.stringify({ id, ...body }) }) }) as Op
export const reg = (id: 'title' | 'trash' | 'created', value: unknown, base = 0) => ({ kind: 'board', id, base, deleted: false, data: JSON.stringify(value) }) as Op

export type Account = Awaited<ReturnType<typeof account>>

export async function account(name: string) {
  const email = `${name}-${crypto.randomUUID()}@example.com`
  const cookie = await browserSignIn(email)
  const { accessToken, user } = await desktopSignIn(cookie)
  const headers = { ...bearer(accessToken), ...PROTO }
  const send = (method: string, path: string, body?: unknown) =>
    call(path, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return {
    userId: user.id, email, cookie, headers, send,
    push: (board: string, ops: Op[]) => send('POST', `/v1/boards/${board}/push`, { commandId: crypto.randomUUID(), ops }),
    pull: async (board: string) => {
      const r = await send('GET', `/v1/boards/${board}/pull?after=0`)
      expect(r.status).toBe(200)
      return PullResponse.parse(await r.json())
    },
    library: async () => {
      const r = await send('GET', '/v1/library')
      expect(r.status).toBe(200)
      return LibraryResponse.parse(await r.json())
    },
    /** PUT, GET or DELETE on /v1/boards/<board>/people[/<who>]. */
    people: (method: string, board: string, who?: string, body?: unknown) =>
      send(method, `/v1/boards/${board}/people${who === undefined ? '' : '/' + encodeURIComponent(who)}`, body),
    /** Uploads a PNG of these bytes to this account's files, and returns its name. */
    upload: async (text: string) => {
      const bytes = new TextEncoder().encode(text)
      const name = FileName.parse([...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('') + '.png')
      expect((await call(`/v1/files/${name}`, { method: 'PUT', headers: { ...headers, 'content-length': String(bytes.length) }, body: bytes })).status).toBe(200)
      return name
    },
  }
}

const signedIn = new Map<string, Account>()
/**
 * One account per name in a test file: a sign-in costs more than a test, so tests share accounts and each uses boards
 * of its own. A test that changes an account (its email unverified, its invite count) gives it a name of its own.
 * One after another: browserSignIn reads its code from the console, and two at once would read each other's.
 */
export async function accounts(...names: string[]) {
  const made = []
  for (const name of names) {
    if (!signedIn.has(name)) signedIn.set(name, await account(name))
    made.push(signedIn.get(name)!)
  }
  return made
}

/** A board of this account in the cloud: a title and a box, and its row in the library (the alarm run now). */
export async function cloudBoard(owner: Account, title = 'friday architecture') {
  const b = newBoardId()
  expect((await owner.push(b, [reg('title', title), shape('box')])).status).toBe(200)
  await runDurableObjectAlarm(env.BOARD.getByName(`${owner.userId}/${b}`))
  return b
}

export const shareRow = (b: string) => env.DB.prepare('select owner_id as ownerId, join_by_link as joinByLink, join_key as joinKey from board_share where board_id = ?').bind(b).first<{ ownerId: string; joinByLink: number; joinKey: string | null }>()
