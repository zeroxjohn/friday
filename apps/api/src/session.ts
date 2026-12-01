import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from 'jose'
import { AUDIENCE, createAuth } from './auth'
import type { Env } from './env'

/** The caller behind a bearer access token. */
export interface AuthedUser {
  userId: string
  deviceId: string
  sessionId: string
}

/** Thrown by requireUser; the router answers 401. */
export class Unauthorized extends Error {}

let keys: { verify: ReturnType<typeof createLocalJWKSet>; kids: Set<string> } | null = null

/** Better Auth keeps the signing keys in D1 (jwks). Read them once per isolate, and again only for an unknown kid. */
async function loadKeys(env: Env) {
  const { results } = await env.DB.prepare('select id, publicKey, alg from jwks').all<{ id: string; publicKey: string; alg: string | null }>()
  return {
    verify: createLocalJWKSet({ keys: results.map((r) => ({ ...JSON.parse(r.publicKey), kid: r.id, alg: r.alg ?? 'EdDSA' })) }),
    kids: new Set(results.map((r) => r.id)),
  }
}

/** Who is calling, from the access token alone. No D1 read once the keys are cached, so a revoked device keeps access
 *  until its token expires (10 minutes at most). Sync calls this on every request (FRID-86). */
export async function requireUser(request: Request, env: Env): Promise<AuthedUser> {
  const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token) throw new Unauthorized()
  try {
    const { kid } = decodeProtectedHeader(token)
    if (!keys || !kid || !keys.kids.has(kid)) keys = await loadKeys(env)
    const { payload } = await jwtVerify(token, keys.verify, { issuer: env.BASE_URL, audience: AUDIENCE, algorithms: ['EdDSA'] })
    const { sub, sid, did } = payload
    if (typeof sub !== 'string' || typeof sid !== 'string' || typeof did !== 'string') throw new Unauthorized()
    return { userId: sub, deviceId: did, sessionId: sid }
  } catch {
    throw new Unauthorized()
  }
}

/** A person looking at a board: the app, or a signed-in browser. */
export interface Viewer { userId: string }

/**
 * Who is looking, for the routes a page calls (docs/share-v2.md): the app's bearer token when the request has one,
 * else the browser's Better Auth session cookie. Routes take it through handleViewer (sync/http.ts), which checks the
 * origin of a cookie call that changes something.
 */
export async function requireViewer(request: Request, env: Env): Promise<Viewer> {
  if (request.headers.has('authorization')) return { userId: (await requireUser(request, env)).userId }
  const session = await createAuth(env).api.getSession({ headers: request.headers })
  if (!session) throw new Unauthorized()
  return { userId: session.user.id }
}
