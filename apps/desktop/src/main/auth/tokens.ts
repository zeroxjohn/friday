import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { AuthUser } from '../../bridge/types'

/** What survives a restart: the refresh token and who it belongs to. The access token stays in memory only. */
export interface SavedAuth {
  refreshToken: string
  user: AuthUser
}

/** The part of Electron's safeStorage this uses (its async API), or a fake in tests. The backend is Linux only. */
export interface Vault {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(text: string): Promise<Buffer>
  decryptStringAsync(data: Buffer): Promise<{ result: string }>
  getSelectedStorageBackend?(): string
}

/** userData/auth.bin: the saved sign-in, encrypted with the OS keychain (macOS: "friday Safe Storage" in Keychain).
 *  With no real keychain the token is not written at all, so friday asks for sign-in at the next launch instead. */
export class TokenStore {
  constructor(private file: string, private vault: Vault, private platform: string = process.platform) {}

  /** Whether a save would reach the disk. */
  async canPersist() {
    if (this.platform === 'linux' && this.vault.getSelectedStorageBackend?.() === 'basic_text') return false
    return this.vault.isAsyncEncryptionAvailable()
  }

  /** Reads the file before asking the keychain, so a person who never signed in never sees a Keychain prompt. */
  async load(): Promise<SavedAuth | null> {
    let data: Buffer
    try { data = await readFile(this.file) } catch { return null }
    if (!(await this.canPersist())) return null
    try {
      const v = JSON.parse((await this.vault.decryptStringAsync(data)).result) as SavedAuth
      if (typeof v?.refreshToken === 'string' && typeof v.user?.id === 'string' && typeof v.user.email === 'string') return v
    } catch { /* another keychain or a broken file */ }
    await this.clear()
    return null
  }

  /** Returns false when the token could only be kept in memory. */
  async save(v: SavedAuth): Promise<boolean> {
    if (!(await this.canPersist())) return false
    await writeFile(this.file + '.tmp', await this.vault.encryptStringAsync(JSON.stringify(v)), { mode: 0o600 })
    await rename(this.file + '.tmp', this.file)
    return true
  }

  async clear() {
    await rm(this.file, { force: true })
  }
}
