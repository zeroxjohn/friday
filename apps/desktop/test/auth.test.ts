// The friday account in main without Electron: the token store, the deep-link parser, the loopback callback and the
// auth service against a fake Worker. The Worker itself is tested in services/api.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findDeepLink, parseAuthCallback } from '../src/main/auth/deepLink'
import { startLoopback } from '../src/main/auth/loopback'
import { AuthService } from '../src/main/auth/service'
import { TokenStore, type Vault } from '../src/main/auth/tokens'
import type { AuthStatus } from '../src/bridge/types'

const root = mkdtempSync(join(tmpdir(), 'friday-auth-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const file = () => join(root, 'auth-' + ++n + '.bin')

/** A keychain that "encrypts" by reversing and prefixing, so a test can see the file is not plain JSON. */
const vault = (over: Partial<Vault> = {}): Vault => ({
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (t) => Buffer.from('enc:' + t.split('').reverse().join('')),
  decryptStringAsync: async (b) => { const s = b.toString(); if (!s.startsWith('enc:')) throw new Error('bad'); return { result: s.slice(4).split('').reverse().join('') } },
  ...over,
})
const user = { id: 'u1', email: 'ada@example.com', name: '' }

describe('TokenStore', () => {
  it('saves the refresh token encrypted, owner-only, and loads it back', async () => {
    const f = file()
    const s = new TokenStore(f, vault(), 'darwin')
    expect(await s.save({ refreshToken: 'r1', user })).toBe(true)
    expect(readFileSync(f, 'utf8')).not.toContain('r1')
    expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(await new TokenStore(f, vault(), 'darwin').load()).toEqual({ refreshToken: 'r1', user })
  })

  it('never asks the keychain when there is no file', async () => {
    let asked = 0
    const s = new TokenStore(file(), vault({ isAsyncEncryptionAvailable: async () => { asked++; return true } }), 'darwin')
    expect(await s.load()).toBeNull()
    expect(asked).toBe(0)
  })

  it('keeps nothing on disk without a real keychain (Linux basic_text, or no encryption)', async () => {
    const f = file()
    const linux = new TokenStore(f, vault({ getSelectedStorageBackend: () => 'basic_text' }), 'linux')
    expect(await linux.canPersist()).toBe(false)
    expect(await linux.save({ refreshToken: 'r1', user })).toBe(false)
    expect(existsSync(f)).toBe(false)
    expect(await new TokenStore(f, vault({ isAsyncEncryptionAvailable: async () => false }), 'darwin').save({ refreshToken: 'r1', user })).toBe(false)
    expect(await new TokenStore(f, vault({ getSelectedStorageBackend: () => 'gnome_libsecret' }), 'linux').canPersist()).toBe(true)
  })

  it('drops a file it cannot read', async () => {
    const f = file()
    writeFileSync(f, 'garbage')
    expect(await new TokenStore(f, vault(), 'darwin').load()).toBeNull()
    expect(existsSync(f)).toBe(false)
  })
})

describe('deep links', () => {
  it('reads friday://auth and the loopback callback', () => {
    expect(parseAuthCallback('friday://auth?code=c1&state=s1')).toEqual({ code: 'c1', state: 's1' })
    expect(parseAuthCallback('friday://auth/?code=c1&state=s1')).toEqual({ code: 'c1', state: 's1' })
    expect(parseAuthCallback('http://127.0.0.1:5123/callback?code=c1&state=s1')).toEqual({ code: 'c1', state: 's1' })
  })
  it('ignores anything else', () => {
    for (const u of ['friday://board/x?code=c&state=s', 'friday://auth?code=c', 'https://evil.example/callback?code=c&state=s', 'http://localhost:5123/callback?code=c&state=s', 'not a url'])
      expect(parseAuthCallback(u)).toBeNull()
  })
  it('finds a friday:// argument in argv (Windows and Linux)', () => {
    expect(findDeepLink(['/app/friday', '--flag', 'friday://auth?code=c&state=s'])).toBe('friday://auth?code=c&state=s')
    expect(findDeepLink(['/app/friday', 'board.friday'])).toBeNull()
  })
})

describe('loopback callback', () => {
  it('serves one callback on 127.0.0.1 and then closes', async () => {
    const got: string[] = []
    const lb = await startLoopback((u) => got.push(u), 60_000)
    expect(lb.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    const r = await fetch(lb.redirectUri + '?code=c1&state=s1')
    expect(r.status).toBe(200)
    expect(await r.text()).toContain('close this tab')
    expect(got).toEqual([lb.redirectUri + '?code=c1&state=s1'])
    await expect(fetch(lb.redirectUri + '?code=c2&state=s2')).rejects.toThrow()
  })
})

/** A fake friday-api: checks PKCE like the Worker and counts calls. */
function fakeApi() {
  const calls: { path: string; body: Record<string, string>; auth?: string }[] = []
  let challenge = ''
  let refreshN = 0
  const state = { refreshStatus: 200, devicesStatus: 200, offline: false }
  const tokens = () => ({ accessToken: 'a' + refreshN, expiresIn: 600, refreshToken: 'r' + refreshN, user })
  const f = (async (input: URL | string, init?: RequestInit) => {
    if (state.offline) throw new TypeError('fetch failed')
    const url = new URL(String(input))
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ path: url.pathname, body, auth: (init?.headers as Record<string, string> | undefined)?.authorization })
    if (url.pathname === '/api/desktop/token') {
      const ok = createHash('sha256').update(body.verifier).digest('base64url') === challenge && body.code === 'good-code'
      return ok ? Response.json(tokens()) : Response.json({ error: 'invalid code' }, { status: 400 })
    }
    if (url.pathname === '/api/desktop/refresh') {
      await new Promise((r) => setTimeout(r, 5))
      if (state.refreshStatus !== 200) return Response.json({}, { status: state.refreshStatus })
      refreshN++
      return Response.json(tokens())
    }
    if (url.pathname === '/api/desktop/sign-out') return Response.json({ ok: true })
    if (url.pathname === '/api/devices') return state.devicesStatus === 200 ? Response.json({ devices: [] }) : Response.json({}, { status: state.devicesStatus })
    return Response.json({}, { status: 404 })
  }) as typeof fetch
  return { f, calls, state, setChallenge: (c: string) => { challenge = c } }
}

async function service(opts: { now?: () => number; saved?: boolean } = {}) {
  const api = fakeApi()
  const store = new TokenStore(file(), vault(), 'darwin')
  if (opts.saved) await store.save({ refreshToken: 'r-saved', user })
  const opened: string[] = []
  const seen: AuthStatus[] = []
  let devices = 0
  const auth = new AuthService({
    api: 'https://friday.test', store, fetch: api.f, now: opts.now,
    device: () => { devices++; return { id: 'dev-1234-abcd', name: 'Test Mac', platform: 'darwin' } },
    openExternal: async (u) => { opened.push(u); api.setChallenge(new URL(u).searchParams.get('challenge')!) },
    changed: (s) => seen.push(s),
  })
  const callback = (code = 'good-code') => 'friday://auth?code=' + code + '&state=' + new URL(opened.at(-1)!).searchParams.get('state')
  return { auth, api, store, opened, seen, callback, devicesAsked: () => devices }
}

describe('AuthService', () => {
  it('is signed out by default and opens the sign-in page with a PKCE challenge, state and device', async () => {
    const t = await service()
    expect((await t.auth.status()).state).toBe('signed-out')
    expect(await t.auth.getAccessToken()).toBeNull()
    expect(t.devicesAsked()).toBe(0)
    expect((await t.auth.signIn()).state).toBe('signing-in')
    const u = new URL(t.opened[0])
    expect(u.origin + u.pathname).toBe('https://friday.test/desktop')
    expect(u.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(u.searchParams.get('state')!.length).toBeGreaterThanOrEqual(16)
    expect(u.searchParams.get('device')).toBe('dev-1234-abcd')
    expect(u.searchParams.get('redirect_uri')).toBe('friday://auth')
  })

  it('trades the callback for tokens, saves only the refresh token, and hands out the access token', async () => {
    const t = await service()
    await t.auth.signIn()
    expect(await t.auth.handleUrl(t.callback())).toBe(true)
    expect((await t.auth.status())).toMatchObject({ state: 'signed-in', user, persisted: true })
    expect((await t.store.load())).toEqual({ refreshToken: 'r0', user })
    expect(await t.auth.getAccessToken()).toBe('a0')
    expect(t.api.calls.filter((c) => c.path === '/api/desktop/token')[0].body).toMatchObject({ deviceId: 'dev-1234-abcd', deviceName: 'Test Mac', platform: 'darwin' })
  })

  it('ignores a callback with the wrong state, one with no sign-in waiting, and an old one', async () => {
    let now = 1_000_000
    const t = await service({ now: () => now })
    expect(await t.auth.handleUrl('friday://auth?code=good-code&state=nobody-asked')).toBe(false)
    await t.auth.signIn()
    expect(await t.auth.handleUrl('friday://auth?code=good-code&state=wrong-state-0000')).toBe(false)
    expect((await t.auth.status()).state).toBe('signing-in')
    now += 11 * 60_000
    expect(await t.auth.handleUrl(t.callback())).toBe(false)
    expect((await t.auth.status())).toMatchObject({ state: 'signed-out', error: expect.stringContaining('old') })
    expect(t.api.calls.length).toBe(0)
  })

  it('reports a code the server refuses, and stays signed out', async () => {
    const t = await service()
    await t.auth.signIn()
    expect(await t.auth.handleUrl(t.callback('bad-code'))).toBe(false)
    expect((await t.auth.status())).toMatchObject({ state: 'signed-out', error: expect.any(String) })
  })

  it('refreshes once for many callers, a minute before expiry', async () => {
    let now = 0
    const t = await service({ now: () => now, saved: true })
    expect((await t.auth.status()).state).toBe('signed-in')
    const tokens = await Promise.all([t.auth.getAccessToken(), t.auth.getAccessToken(), t.auth.getAccessToken()])
    expect(tokens).toEqual(['a1', 'a1', 'a1'])
    expect(t.api.calls.filter((c) => c.path === '/api/desktop/refresh').length).toBe(1)
    expect((await t.store.load())?.refreshToken).toBe('r1')
    now += 8 * 60_000
    expect(await t.auth.getAccessToken()).toBe('a1')
    now += 61_000
    expect(await t.auth.getAccessToken()).toBe('a2')
    expect(t.api.calls.at(-1)!.body.refreshToken).toBe('r1')
  })

  it('signs out when the server says the session is over, and keeps the sign-in when offline', async () => {
    const t = await service({ saved: true })
    t.api.state.offline = true
    await expect(t.auth.getAccessToken()).rejects.toThrow()
    expect((await t.auth.status()).state).toBe('signed-in')
    t.api.state.offline = false
    t.api.state.refreshStatus = 401
    await expect(t.auth.getAccessToken()).rejects.toThrow()
    expect((await t.auth.status())).toMatchObject({ state: 'signed-out', error: expect.stringContaining('signed out') })
    expect((await t.store.load())).toBeNull()
  })

  it('retries a 401 once with a fresh token', async () => {
    const t = await service({ saved: true })
    t.api.state.devicesStatus = 401
    await expect(t.auth.devices()).rejects.toThrow()
    expect(t.api.calls.filter((c) => c.path === '/api/devices').length).toBe(2)
    expect(t.api.calls.filter((c) => c.path === '/api/desktop/refresh').length).toBe(2)
  })

  it('sign-out revokes on the server with the refresh token and forgets it here, even offline', async () => {
    const t = await service({ saved: true })
    expect((await t.auth.signOut()).state).toBe('signed-out')
    expect(t.api.calls.at(-1)).toMatchObject({ path: '/api/desktop/sign-out', body: { refreshToken: 'r-saved' } })
    expect((await t.store.load())).toBeNull()
    const off = await service({ saved: true })
    off.api.state.offline = true
    expect((await off.auth.signOut()).state).toBe('signed-out')
    expect((await off.store.load())).toBeNull()
  })

  it('tells the page every change, ending signed in', async () => {
    const t = await service()
    await t.auth.signIn()
    await t.auth.handleUrl(t.callback())
    await new Promise((r) => setTimeout(r, 0))
    expect(t.seen.map((s) => s.state)).toEqual(['signing-in', 'signing-in', 'signed-in'])
  })
})
