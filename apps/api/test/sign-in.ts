import { env } from 'cloudflare:workers'
import { expect, vi } from 'vitest'
import { challengeOf } from '../src/desktop'
import worker from '../src/index'

// Sign-in as the desktop app does it, shared by the Worker tests.

export const BASE = env.BASE_URL
export const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(BASE + path, init), env)
export const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...headers }, body: JSON.stringify(body) })
export const bearer = (t: string) => ({ authorization: 'Bearer ' + t })
export const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export const rand = () => b64(crypto.getRandomValues(new Uint8Array(32)))

/** Signs in in the "browser" with an email code (read from the dev console line) and returns the session cookie. */
export async function browserSignIn(email: string) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  expect((await post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' })).status).toBe(200)
  const otp = /code is (\d{6})/.exec(log.mock.calls.map((c) => String(c[0])).join('\n'))![1]
  log.mockRestore()
  const r = await post('/api/auth/sign-in/email-otp', { email, otp })
  expect(r.status).toBe(200)
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}

/** The app's half: a PKCE pair, then the page's authorize call, then the code exchange. */
export async function desktopSignIn(cookie: string, deviceId: string = crypto.randomUUID(), deviceName = 'Test Mac') {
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
