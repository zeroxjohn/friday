// provider_bindings rows (schema.ts): which CLI, where, and the last status friday saw. No token, key or password:
// the columns cannot hold one, and settings only ever gets the fields below.
import type { DatabaseSync } from 'node:sqlite'
import type { ProviderAccount, ProviderAuth, ProviderId } from '../../bridge/types'

export interface Binding {
  id: string
  provider: ProviderId
  label: string
  executable: string | null
  customExecutable: string | null
  configDir: string | null
  version: string | null
  auth: ProviderAuth
  account: ProviderAccount | null
  problem: string | null
  checkedAt: number | null
}

interface Row { id: string; provider: string; label: string; executable: string | null; config_dir: string | null; settings: string }

const fromRow = (r: Row): Binding => {
  let s: Partial<Binding> = {}
  try { s = JSON.parse(r.settings) } catch { /* a broken settings blob reads as "never checked" */ }
  return {
    id: r.id, provider: r.provider as ProviderId, label: r.label, executable: r.executable, customExecutable: s.customExecutable ?? null, configDir: r.config_dir,
    version: s.version ?? null, auth: s.auth ?? 'unknown', account: s.account ?? null, problem: s.problem ?? null, checkedAt: s.checkedAt ?? null,
  }
}

export function readBindings(db: DatabaseSync): Binding[] {
  return (db.prepare('SELECT id, provider, label, executable, config_dir, settings FROM provider_bindings ORDER BY created_at, id').all() as unknown as Row[]).map(fromRow)
}

export function writeBinding(db: DatabaseSync, b: Binding, now = Date.now()) {
  const settings = JSON.stringify({
    version: b.version, auth: b.auth, checkedAt: b.checkedAt, problem: b.problem,
    ...(b.customExecutable ? { customExecutable: b.customExecutable } : {}),
    account: b.account && { email: b.account.email, plan: b.account.plan, method: b.account.method, org: b.account.org },
  })
  db.prepare(`INSERT INTO provider_bindings(id, provider, label, executable, config_dir, settings, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET executable = excluded.executable, config_dir = excluded.config_dir, settings = excluded.settings, updated_at = excluded.updated_at`)
    .run(b.id, b.provider, b.label, b.executable, b.configDir, settings, now, now)
}
