import { createHash, randomBytes } from 'node:crypto'
import type { AuthDevice, AuthStatus, AuthUser } from '../../bridge/types'
import { parseAuthCallback } from './deepLink'
import type { SavedAuth, TokenStore } from './tokens'

const SIGN_IN_TTL_MS = 10 * 60_000
const EARLY_REFRESH_MS = 60_000

export interface Device { id: string; name: string; platform: string }

export interface AuthDeps {
  api: string
  store: TokenStore
  /** Called on the first sign-in, so a person who never signs in gets no device id. */
  device(): Device
  openExternal(url: string): Promise<void>
  /** Dev builds: a loopback callback server. Packaged builds use friday://auth. */
  loopback?: (onUrl: (url: string) => void, ttlMs: number) => Promise<{ redirectUri: string; close(): void }>
  changed(s: AuthStatus): void
  /** apiFetch in the app (Chromium's network stack); a fake Worker in tests. */
  fetch(input: URL, init?: RequestInit): Promise<Response>
  now?: () => number
}

interface Tokens { accessToken: string; expiresIn: number; refreshToken: string; user: AuthUser }
interface Pending { verifier: string; state: string; expiresAt: number; close?: () => void }
class HttpError extends Error { constructor(readonly status: number) { super('HTTP ' + status) } }

const b64url = (b: Buffer) => b.toString('base64url')

/** friday's account in main (captain drive handoffs/public/auth.md). Signed out is the default and changes nothing.
 *  Sign-in opens the browser; the callback carries a one-time code that main trades, with its PKCE verifier, for a
 *  10-minute access token (memory only) and a refresh token (TokenStore). The page only ever sees AuthStatus. */
export class AuthService {
  private saved: SavedAuth | null = null
  private ready: Promise<void>
  private access: { token: string; expiresAt: number } | null = null
  private pending: Pending | null = null
  private refreshing: Promise<string | null> | null = null
  private error: string | null = null
  private exchanging = false

  constructor(private deps: AuthDeps) {
    this.ready = deps.store.load().then((v) => { this.saved = v })
  }

  private now = () => (this.deps.now ?? Date.now)()

  async status(): Promise<AuthStatus> {
    await this.ready
    const base = { error: this.error ?? undefined, persisted: await this.deps.store.canPersist() }
    if (this.saved) return { ...base, state: 'signed-in', user: this.saved.user }
    if (this.exchanging || (this.pending && this.pending.expiresAt > this.now())) return { ...base, state: 'signing-in' }
    return { ...base, state: 'signed-out' }
  }

  private emit() { void this.status().then((s) => this.deps.changed(s)) }

  /** Opens the sign-in page in the default browser. A second call replaces the first request. */
  async signIn(): Promise<AuthStatus> {
    this.cancel(false)
    this.error = null
    const verifier = b64url(randomBytes(32))
    const state = b64url(randomBytes(16))
    const challenge = b64url(createHash('sha256').update(verifier).digest())
    const loop = this.deps.loopback ? await this.deps.loopback((url) => void this.handleUrl(url), SIGN_IN_TTL_MS) : null
    this.pending = { verifier, state, expiresAt: this.now() + SIGN_IN_TTL_MS, close: loop?.close }
    const url = new URL('/desktop', this.deps.api)
    url.search = new URLSearchParams({ challenge, state, device: this.deps.device().id, redirect_uri: loop?.redirectUri ?? 'friday://auth' }).toString()
    await this.deps.openExternal(url.toString())
    this.emit()
    return this.status()
  }

  cancel(emit = true) {
    this.pending?.close?.()
    this.pending = null
    if (emit) this.emit()
  }

  /** A friday:// link (open-url, second-instance) or a loopback callback. Returns whether it was ours and worked. */
  async handleUrl(url: string): Promise<boolean> {
    const cb = parseAuthCallback(url)
    const p = this.pending
    if (!cb || !p) return false
    if (cb.state !== p.state || p.expiresAt <= this.now()) {
      this.error = 'That sign-in link is old. Choose Sign in again.'
      this.emit()
      return false
    }
    this.cancel(false)
    this.exchanging = true
    this.emit()
    try {
      const d = this.deps.device()
      await this.accept(await this.post<Tokens>('/api/desktop/token', { code: cb.code, verifier: p.verifier, deviceId: d.id, deviceName: d.name, platform: d.platform }))
      return true
    } catch (err) {
      this.error = err instanceof HttpError ? 'Sign-in did not finish. Try again.' : 'Could not reach ' + new URL(this.deps.api).host + '. Check the connection and try again.'
      return false
    } finally {
      this.exchanging = false
      this.emit()
    }
  }

  private async accept(t: Tokens) {
    this.access = { token: t.accessToken, expiresAt: this.now() + t.expiresIn * 1000 }
    this.saved = { refreshToken: t.refreshToken, user: t.user }
    this.error = null
    await this.deps.store.save(this.saved)
  }

  /** What sync calls (FRID-86): a live access token, or null when signed out. One refresh at a time. fresh: the last
   *  token got a 401, so refresh even if it has not expired. */
  async getAccessToken(fresh = false): Promise<string | null> {
    await this.ready
    if (!this.saved) return null
    if (!fresh && this.access && this.access.expiresAt - EARLY_REFRESH_MS > this.now()) return this.access.token
    return (this.refreshing ??= this.refresh().finally(() => { this.refreshing = null }))
  }

  private async refresh(): Promise<string | null> {
    const saved = this.saved
    if (!saved) return null
    try {
      await this.accept(await this.post<Tokens>('/api/desktop/refresh', { refreshToken: saved.refreshToken }))
      this.emit()
      return this.access!.token
    } catch (err) {
      // 401: revoked on another device, or expired. Anything else (offline): keep the sign-in and try later.
      if (err instanceof HttpError && err.status === 401) await this.end('You were signed out. Sign in again to sync.')
      throw err
    }
  }

  /** Revokes this device's session on the server when it can, and always forgets it here. Local boards stay. */
  async signOut(): Promise<AuthStatus> {
    await this.ready
    const saved = this.saved
    await this.end(null)
    if (saved) await this.post('/api/desktop/sign-out', { refreshToken: saved.refreshToken }).catch(() => {})
    return this.status()
  }

  private async end(error: string | null) {
    this.saved = null
    this.access = null
    this.error = error
    await this.deps.store.clear()
    this.emit()
  }

  async devices(): Promise<AuthDevice[]> {
    return (await this.authed<{ devices: AuthDevice[] }>('GET', '/api/devices')).devices
  }

  async revokeDevice(sessionId: string): Promise<AuthDevice[]> {
    await this.authed('DELETE', '/api/devices/' + encodeURIComponent(sessionId))
    return this.devices()
  }

  /** A call with the access token; a 401 refreshes once and retries. */
  private async authed<T>(method: string, path: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.getAccessToken()
      if (!token) throw new Error('signed out')
      const r = await this.deps.fetch(new URL(path, this.deps.api), { method, headers: { authorization: 'Bearer ' + token } })
      if (r.status === 401 && attempt === 0) { this.access = null; continue }
      if (!r.ok) throw new HttpError(r.status)
      return (await r.json()) as T
    }
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const r = await this.deps.fetch(new URL(path, this.deps.api), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!r.ok) throw new HttpError(r.status)
    return (await r.json()) as T
  }
}
