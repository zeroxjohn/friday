import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * Dev runs used to keep their data in appData/@friday/desktop (Electron names it after package.json's name); the
 * packaged app uses appData/friday. Both now use appData/friday. This copies a dev folder's library, its
 * localStorage (where friday v0 kept its autosave) and the small preference files across. A copy happens only
 * where the target has nothing yet, so it runs once and never overwrites; the old folder is left as it was.
 * Returns what it copied.
 */
export function migrateUserData(from: string, to: string): string[] {
  if (from === to || !existsSync(from)) return []
  const copied: string[] = []
  mkdirSync(to, { recursive: true })
  const db = join(from, 'friday.db')
  const target = join(to, 'friday.db')
  if (existsSync(db) && !existsSync(target)) {
    // VACUUM INTO writes one consistent file that includes what is still in the WAL, even while a dev build has it open
    const src = new DatabaseSync(db, { readOnly: true })
    try {
      src.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`)
    } finally {
      src.close()
    }
    copied.push('friday.db')
  }
  for (const name of ['Local Storage', 'prefs.json', 'window-state.json']) {
    if (!existsSync(join(from, name)) || existsSync(join(to, name))) continue
    cpSync(join(from, name), join(to, name), { recursive: true })
    copied.push(name)
  }
  return copied
}
