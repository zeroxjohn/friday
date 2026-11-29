import { ACCESS_TTL_SECONDS, type Auth } from './auth'
import type { Env } from './env'
import { requireUser } from './session'

// The desktop app's tokens (README.md). The browser signs in with Better Auth; the page asks /authorize for a
// one-time code bound to the app's PKCE challenge; the app trades code + verifier for a 10-minute JWT and a refresh
// token that rotates on every use.

export const CODE_TTL_MS = 2 * 60_000
export const REFRESH_TTL_MS = 60 * 24 * 60 * 60_000

const B64URL = /^[A-Za-z0-9_-]+$/
const isB64 = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max && B64URL.test(v)
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max
const isDeviceId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v)

/** friday://auth for packaged apps; a loopback callback (RFC 8252) for dev builds, where friday:// may open another copy. */
export function allowedRedirect(uri: unknown): uri is string {
  if (uri === 'friday://auth') return true
  if (typeof uri !== 'string') return false
  return /^http:\/\/127\.0\.0\.1:\d{2,5}\/callback$/.test(uri)
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)))
const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
export const hash = async (text: string) => [...(await digest(text))].map((b) => b.toString(16).padStart(2, '0')).join('')
export const challengeOf = async (verifier: string) => b64url(await digest(verifier))

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const fail = (status: number, error: string) => json({ error }, status)
const body = async (req: Request): Promise<Record<string, unknown>> => {
  try {
    const b = await req.json()
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

interface SessionRow { id: string; user_id: string; device_id: string; expires_at: number; revoked_at: number | null }
interface UserRow { id: string; email: string; name: string }

async function issue(env: Env, auth: Auth, s: { id: string; user_id: string; device_id: string }, now: number) {
  const refresh = randomToken()
  await env.DB.batch([
    env.DB.prepare('insert into refresh_token (hash, session_id, created_at) values (?, ?, ?)').bind(await hash(refresh), s.id, now),
    env.DB.prepare('update desktop_session set last_seen_at = ?, expires_at = ? where id = ?').bind(now, now + REFRESH_TTL_MS, s.id),
    env.DB.prepare('update device set last_seen_at = ? where user_id = ? and id = ?').bind(now, s.user_id, s.device_id),
  ])
  const { token } = await auth.api.signJWT({ body: { payload: { sub: s.user_id, sid: s.id, did: s.device_id, iat: Math.floor(now / 1000) } } })
  const user = await env.DB.prepare('select id, email, name from "user" where id = ?').bind(s.user_id).first<UserRow>()
  return { accessToken: token, expiresIn: ACCESS_TTL_SECONDS, refreshToken: refresh, user }
}

/** The page, signed in in the browser, asks for a code for the app that opened it. */
async function authorize(req: Request, env: Env, auth: Auth) {
  if (req.headers.get('origin') !== new URL(env.BASE_URL).origin) return fail(403, 'bad origin')
  const session = await auth.api.getSession({ headers: req.headers })
  if (!session) return fail(401, 'not signed in')
  const b = await body(req)
  if (!isB64(b.challenge, 43, 43) || !isB64(b.state, 16, 128) || !isDeviceId(b.deviceId) || !allowedRedirect(b.redirectUri)) return fail(400, 'bad request')
  const now = Date.now()
  const code = randomToken()
  await env.DB.batch([
    env.DB.prepare('delete from desktop_code where expires_at < ?').bind(now),
    env.DB.prepare('insert into desktop_code (hash, user_id, challenge, device_id, expires_at) values (?, ?, ?, ?, ?)')
      .bind(await hash(code), session.user.id, b.challenge, b.deviceId, now + CODE_TTL_MS),
  ])
  const location = new URL(b.redirectUri)
  location.searchParams.set('code', code)
  location.searchParams.set('state', b.state)
  return json({ location: location.toString() })
}

/** The app trades the code and its PKCE verifier for tokens. One session per device: an older one is revoked. */
async function token(req: Request, env: Env, auth: Auth) {
  const b = await body(req)
  if (!isB64(b.code, 43, 43) || !isB64(b.verifier, 43, 128) || !isDeviceId(b.deviceId) || !isText(b.deviceName, 100) || !isText(b.platform, 20)) return fail(400, 'bad request')
  const now = Date.now()
  const row = await env.DB.prepare('update desktop_code set used_at = ? where hash = ? and used_at is null and expires_at > ? returning user_id, challenge, device_id')
    .bind(now, await hash(b.code), now).first<{ user_id: string; challenge: string; device_id: string }>()
  if (!row || row.challenge !== (await challengeOf(b.verifier)) || row.device_id !== b.deviceId) return fail(400, 'invalid code')
  const s = { id: crypto.randomUUID(), user_id: row.user_id, device_id: b.deviceId }
  await env.DB.batch([
    env.DB.prepare('update desktop_session set revoked_at = ? where user_id = ? and device_id = ? and revoked_at is null').bind(now, s.user_id, s.device_id),
    env.DB.prepare('insert into device (user_id, id, name, platform, created_at, last_seen_at) values (?, ?, ?, ?, ?, ?) on conflict (user_id, id) do update set name = excluded.name, platform = excluded.platform')
      .bind(s.user_id, s.device_id, b.deviceName.trim(), b.platform, now, now),
    env.DB.prepare('insert into desktop_session (id, user_id, device_id, created_at, last_seen_at, expires_at) values (?, ?, ?, ?, ?, ?)')
      .bind(s.id, s.user_id, s.device_id, now, now, now + REFRESH_TTL_MS),
  ])
  return json(await issue(env, auth, s, now))
}

/** Rotate: the old refresh token stops working. An already-rotated token coming back revokes its session. */
async function refresh(req: Request, env: Env, auth: Auth) {
  const b = await body(req)
  if (!isB64(b.refreshToken, 43, 43)) return fail(400, 'bad request')
  const now = Date.now()
  const h = await hash(b.refreshToken)
  const rotated = await env.DB.prepare('update refresh_token set rotated_at = ? where hash = ? and rotated_at is null returning session_id').bind(now, h).first<{ session_id: string }>()
  if (!rotated) {
    const old = await env.DB.prepare('select session_id from refresh_token where hash = ?').bind(h).first<{ session_id: string }>()
    if (old) await env.DB.prepare('update desktop_session set revoked_at = ? where id = ? and revoked_at is null').bind(now, old.session_id).run()
    return fail(401, 'invalid refresh token')
  }
  const s = await env.DB.prepare('select id, user_id, device_id, expires_at, revoked_at from desktop_session where id = ?').bind(rotated.session_id).first<SessionRow>()
  if (!s || s.revoked_at !== null || s.expires_at <= now) return fail(401, 'session ended')
  return json(await issue(env, auth, s, now))
}

/** Sign out takes the refresh token, so it works with an expired access token too. */
async function signOut(req: Request, env: Env) {
  const b = await body(req)
  if (!isB64(b.refreshToken, 43, 43)) return fail(400, 'bad request')
  const row = await env.DB.prepare('select session_id from refresh_token where hash = ?').bind(await hash(b.refreshToken)).first<{ session_id: string }>()
  if (row) await env.DB.prepare('update desktop_session set revoked_at = ? where id = ? and revoked_at is null').bind(Date.now(), row.session_id).run()
  return json({ ok: true })
}

/** Account calls take effect at once, so on top of requireUser they check that the session is still live in D1. */
async function bearer(req: Request, env: Env) {
  const u = await requireUser(req, env).catch(() => null)
  if (!u) return null
  const s = await env.DB.prepare('select id, user_id, device_id, expires_at, revoked_at from desktop_session where id = ?').bind(u.sessionId).first<SessionRow>()
  if (!s || s.revoked_at !== null || s.expires_at <= Date.now() || s.user_id !== u.userId) return null
  return s
}

async function me(req: Request, env: Env) {
  const s = await bearer(req, env)
  if (!s) return fail(401, 'unauthorized')
  const user = await env.DB.prepare('select id, email, name from "user" where id = ?').bind(s.user_id).first<UserRow>()
  return json({ user, sessionId: s.id, deviceId: s.device_id })
}

async function devices(req: Request, env: Env) {
  const s = await bearer(req, env)
  if (!s) return fail(401, 'unauthorized')
  const { results } = await env.DB.prepare(
    `select s.id, s.device_id as deviceId, d.name, d.platform, s.created_at as createdAt, s.last_seen_at as lastSeenAt
     from desktop_session s join device d on d.user_id = s.user_id and d.id = s.device_id
     where s.user_id = ? and s.revoked_at is null and s.expires_at > ? order by s.last_seen_at desc`,
  ).bind(s.user_id, Date.now()).all<{ id: string }>()
  return json({ devices: results.map((d) => ({ ...d, current: d.id === s.id })) })
}

async function revoke(req: Request, env: Env, sessionId: string) {
  const s = await bearer(req, env)
  if (!s) return fail(401, 'unauthorized')
  const r = await env.DB.prepare('update desktop_session set revoked_at = ? where id = ? and user_id = ? and revoked_at is null').bind(Date.now(), sessionId, s.user_id).run()
  return r.meta.changes ? json({ ok: true }) : fail(404, 'no such device')
}

export function desktopRoute(req: Request, env: Env, auth: Auth, path: string): Promise<Response> | null {
  const post = req.method === 'POST'
  if (post && path === '/api/desktop/authorize') return authorize(req, env, auth)
  if (post && path === '/api/desktop/token') return token(req, env, auth)
  if (post && path === '/api/desktop/refresh') return refresh(req, env, auth)
  if (post && path === '/api/desktop/sign-out') return signOut(req, env)
  if (req.method === 'GET' && path === '/api/me') return me(req, env)
  if (req.method === 'GET' && path === '/api/devices') return devices(req, env)
  const m = /^\/api\/devices\/([A-Za-z0-9-]{1,64})$/.exec(path)
  if (req.method === 'DELETE' && m) return revoke(req, env, m[1])
  return null
}
