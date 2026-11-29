import { env } from 'cloudflare:workers'
import { createLocalJWKSet, decodeJwt, jwtVerify } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowedRedirect, challengeOf } from '../src/desktop'
import { sendEmail } from '../src/email'
import worker from '../src/index'
import { requireUser, Unauthorized } from '../src/session'

const BASE = env.BASE_URL
const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(BASE + path, init), env)
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...headers }, body: JSON.stringify(body) })
const bearer = (t: string) => ({ authorization: 'Bearer ' + t })
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const rand = () => b64(crypto.getRandomValues(new Uint8Array(32)))

afterEach(() => vi.restoreAllMocks())

/** Signs in in the "browser" with an email code (read from the dev console line) and returns the session cookie. */
async function browserSignIn(email: string) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  expect((await post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' })).status).toBe(200)
  const otp = /code is (\d{6})/.exec(log.mock.calls.map((c) => String(c[0])).join('\n'))![1]
  log.mockRestore()
  const r = await post('/api/auth/sign-in/email-otp', { email, otp })
  expect(r.status).toBe(200)
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

/** The app's half: a PKCE pair, then the page's authorize call, then the code exchange. */
async function desktopSignIn(cookie: string, deviceId: string = crypto.randomUUID(), deviceName = 'Test Mac') {
  const verifier = rand()
  const state = rand()
  const r = await post('/api/desktop/authorize', { challenge: await challengeOf(verifier), state, deviceId, redirectUri: 'friday://auth' }, { cookie })
  expect(r.status).toBe(200)
  const location = new URL(((await r.json()) as { location: string }).location)
  expect(location.href.split('?')[0]).toBe('friday://auth')
  expect(location.searchParams.get('state')).toBe(state)
  const code = location.searchParams.get('code')!
  const t = await post('/api/desktop/token', { code, verifier, deviceId, deviceName, platform: 'darwin' })
  expect(t.status).toBe(200)
  return { ...((await t.json()) as { accessToken: string; refreshToken: string; expiresIn: number; user: { id: string; email: string } }), code, verifier, deviceId }
}

describe('desktop sign-in', () => {
  it('trades a one-time code for tokens, and /me answers with the user', async () => {
    const cookie = await browserSignIn('ada@example.com')
    const t = await desktopSignIn(cookie)
    expect(t.user.email).toBe('ada@example.com')
    expect(t.expiresIn).toBe(600)
    const me = await call('/api/me', { headers: bearer(t.accessToken) })
    expect(me.status).toBe(200)
    expect(await me.json()).toMatchObject({ user: { id: t.user.id, email: 'ada@example.com' }, deviceId: t.deviceId })
  })

  it('signs a 10-minute EdDSA JWT with sub, sid and did that the JWKS verifies', async () => {
    const t = await desktopSignIn(await browserSignIn('jwt@example.com'))
    const jwks = (await (await call('/api/auth/jwks')).json()) as { keys: [] }
    const { payload, protectedHeader } = await jwtVerify(t.accessToken, createLocalJWKSet(jwks), { issuer: BASE, audience: 'friday' })
    expect(protectedHeader.alg).toBe('EdDSA')
    expect(payload.sub).toBe(t.user.id)
    expect(payload.did).toBe(t.deviceId)
    expect(typeof payload.sid).toBe('string')
    expect(payload.exp! - payload.iat!).toBe(600)
  })

  it('uses a code once', async () => {
    const t = await desktopSignIn(await browserSignIn('once@example.com'))
    const again = await post('/api/desktop/token', { code: t.code, verifier: t.verifier, deviceId: t.deviceId, deviceName: 'Test Mac', platform: 'darwin' })
    expect(again.status).toBe(400)
  })

  it('refuses a wrong verifier, another device, and an expired code', async () => {
    const cookie = await browserSignIn('pkce@example.com')
    const deviceId = crypto.randomUUID()
    const codeFor = async (verifier: string) => {
      const r = await post('/api/desktop/authorize', { challenge: await challengeOf(verifier), state: rand(), deviceId, redirectUri: 'friday://auth' }, { cookie })
      return new URL(((await r.json()) as { location: string }).location).searchParams.get('code')!
    }
    const v1 = rand()
    expect((await post('/api/desktop/token', { code: await codeFor(v1), verifier: rand(), deviceId, deviceName: 'M', platform: 'darwin' })).status).toBe(400)
    const v2 = rand()
    expect((await post('/api/desktop/token', { code: await codeFor(v2), verifier: v2, deviceId: crypto.randomUUID(), deviceName: 'M', platform: 'darwin' })).status).toBe(400)
    const v3 = rand()
    const c3 = await codeFor(v3)
    await env.DB.prepare('update desktop_code set expires_at = ?').bind(Date.now() - 1).run()
    expect((await post('/api/desktop/token', { code: c3, verifier: v3, deviceId, deviceName: 'M', platform: 'darwin' })).status).toBe(400)
  })

  it('authorizes only a signed-in browser on our origin, back to friday:// or a loopback callback', async () => {
    const cookie = await browserSignIn('csrf@example.com')
    const ok = { challenge: await challengeOf(rand()), state: rand(), deviceId: crypto.randomUUID(), redirectUri: 'friday://auth' }
    expect((await post('/api/desktop/authorize', ok)).status).toBe(401)
    expect((await post('/api/desktop/authorize', ok, { cookie, origin: 'https://evil.example' })).status).toBe(403)
    expect((await post('/api/desktop/authorize', { ...ok, redirectUri: 'https://evil.example/cb' }, { cookie })).status).toBe(400)
    expect((await post('/api/desktop/authorize', { ...ok, redirectUri: 'http://127.0.0.1:4567/callback' }, { cookie })).status).toBe(200)
  })
})

describe('allowedRedirect', () => {
  it('takes friday://auth and loopback callbacks only', () => {
    expect(allowedRedirect('friday://auth')).toBe(true)
    expect(allowedRedirect('http://127.0.0.1:51234/callback')).toBe(true)
    for (const bad of ['friday://auth/x', 'friday://other', 'http://localhost:5123/callback', 'http://127.0.0.1:5123/callback?x', 'https://127.0.0.1:5123/callback', 'http://127.0.0.1.evil.com:80/callback', null, 3])
      expect(allowedRedirect(bad)).toBe(false)
  })
})

describe('refresh tokens', () => {
  it('rotate on every use', async () => {
    const t = await desktopSignIn(await browserSignIn('rot@example.com'))
    const r = await post('/api/desktop/refresh', { refreshToken: t.refreshToken })
    expect(r.status).toBe(200)
    const next = (await r.json()) as { accessToken: string; refreshToken: string }
    expect(next.refreshToken).not.toBe(t.refreshToken)
    expect(decodeJwt(next.accessToken).sid).toBe(decodeJwt(t.accessToken).sid)
    expect((await post('/api/desktop/refresh', { refreshToken: next.refreshToken })).status).toBe(200)
  })

  it('revoke the session when an old one comes back', async () => {
    const t = await desktopSignIn(await browserSignIn('stolen@example.com'))
    const next = (await (await post('/api/desktop/refresh', { refreshToken: t.refreshToken })).json()) as { accessToken: string; refreshToken: string }
    expect((await post('/api/desktop/refresh', { refreshToken: t.refreshToken })).status).toBe(401)
    expect((await post('/api/desktop/refresh', { refreshToken: next.refreshToken })).status).toBe(401)
    expect((await call('/api/me', { headers: bearer(next.accessToken) })).status).toBe(401)
  })

  it('stop after the session expires', async () => {
    const t = await desktopSignIn(await browserSignIn('old@example.com'))
    await env.DB.prepare('update desktop_session set expires_at = ? where id = ?').bind(Date.now() - 1, decodeJwt(t.accessToken).sid).run()
    expect((await post('/api/desktop/refresh', { refreshToken: t.refreshToken })).status).toBe(401)
  })
})

describe('devices', () => {
  it('lists one session per device, revokes another device, and a new sign-in on a device replaces its session', async () => {
    const cookie = await browserSignIn('multi@example.com')
    const mac = await desktopSignIn(cookie, crypto.randomUUID(), 'MacBook Pro')
    const pc = await desktopSignIn(cookie, crypto.randomUUID(), 'Studio PC')
    const list = async (token: string) => ((await (await call('/api/devices', { headers: bearer(token) })).json()) as { devices: { id: string; name: string; current: boolean }[] }).devices
    const both = await list(mac.accessToken)
    expect(both.map((d) => d.name).sort()).toEqual(['MacBook Pro', 'Studio PC'])
    expect(both.find((d) => d.current)?.name).toBe('MacBook Pro')

    const pcSession = both.find((d) => d.name === 'Studio PC')!.id
    expect((await call('/api/devices/' + pcSession, { method: 'DELETE', headers: bearer(mac.accessToken) })).status).toBe(200)
    expect((await post('/api/desktop/refresh', { refreshToken: pc.refreshToken })).status).toBe(401)
    expect((await call('/api/me', { headers: bearer(pc.accessToken) })).status).toBe(401)
    expect((await list(mac.accessToken)).map((d) => d.name)).toEqual(['MacBook Pro'])

    const again = await desktopSignIn(cookie, mac.deviceId, 'MacBook Pro')
    expect((await call('/api/me', { headers: bearer(mac.accessToken) })).status).toBe(401)
    expect((await list(again.accessToken)).length).toBe(1)
  })

  it("cannot revoke another user's session", async () => {
    const a = await desktopSignIn(await browserSignIn('a@example.com'))
    const b = await desktopSignIn(await browserSignIn('b@example.com'))
    const bSession = String(decodeJwt(b.accessToken).sid)
    expect((await call('/api/devices/' + bSession, { method: 'DELETE', headers: bearer(a.accessToken) })).status).toBe(404)
    expect((await call('/api/me', { headers: bearer(b.accessToken) })).status).toBe(200)
  })

  it('sign-out revokes this session with only the refresh token', async () => {
    const t = await desktopSignIn(await browserSignIn('bye@example.com'))
    expect((await post('/api/desktop/sign-out', { refreshToken: t.refreshToken })).status).toBe(200)
    expect((await post('/api/desktop/refresh', { refreshToken: t.refreshToken })).status).toBe(401)
    expect((await call('/api/me', { headers: bearer(t.accessToken) })).status).toBe(401)
  })

  it('needs a valid bearer token', async () => {
    expect((await call('/api/me')).status).toBe(401)
    expect((await call('/api/me', { headers: bearer('not.a.jwt') })).status).toBe(401)
    expect((await call('/api/devices')).status).toBe(401)
  })
})

describe('sendEmail', () => {
  it('sends through the EMAIL binding from EMAIL_FROM', async () => {
    const send = vi.fn(async () => ({ messageId: 'm1' }))
    await sendEmail({ ...env, EMAIL: { send } as unknown as SendEmail }, { to: 'x@example.com', subject: 's', text: 't' })
    expect(send).toHaveBeenCalledWith({ to: 'x@example.com', from: env.EMAIL_FROM, subject: 's', text: 't' })
  })
  it('refuses to drop an email in production without the binding', async () => {
    await expect(sendEmail({ ...env, EMAIL: undefined, ENVIRONMENT: 'production' }, { to: 'x@example.com', subject: 's', text: 't' })).rejects.toThrow()
  })
})

describe('requireUser', () => {
  const req = (token?: string) => new Request(BASE + '/api/x', { headers: token ? bearer(token) : {} })
  it('answers who is calling from the access token', async () => {
    const t = await desktopSignIn(await browserSignIn('sync@example.com'), 'cafe-device-0001')
    expect(await requireUser(req(t.accessToken), env)).toEqual({ userId: t.user.id, deviceId: 'cafe-device-0001', sessionId: decodeJwt(t.accessToken).sid })
  })
  it('throws Unauthorized for no token, a forged one, and one for another issuer', async () => {
    const t = await desktopSignIn(await browserSignIn('forge@example.com'))
    const [h, p] = t.accessToken.split('.')
    const forged = h + '.' + b64(new TextEncoder().encode(JSON.stringify({ ...decodeJwt(t.accessToken), sub: 'someone-else' }))) + '.' + t.accessToken.split('.')[2]
    for (const bad of [undefined, 'nope', forged, h + '.' + p + '.'])
      await expect(requireUser(req(bad), env)).rejects.toBeInstanceOf(Unauthorized)
    await expect(requireUser(req(t.accessToken), { ...env, BASE_URL: 'https://other.example' })).rejects.toBeInstanceOf(Unauthorized)
  })
})
