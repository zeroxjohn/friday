import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** A small JSON file in userData, saved with a debounce and an atomic rename, and flushed on quit. */
export function jsonStore<T extends object>(name: string, fallback: T) {
  const path = join(app.getPath('userData'), name)
  let value: T = fallback
  try {
    value = { ...fallback, ...JSON.parse(readFileSync(path, 'utf8')) }
  } catch { /* first launch or a broken file: use the fallback */ }
  let timer: NodeJS.Timeout | null = null
  const flush = async () => {
    timer = null
    await writeFile(path + '.tmp', JSON.stringify(value))
    await rename(path + '.tmp', path)
  }
  app.on('will-quit', () => {
    if (!timer) return
    clearTimeout(timer)
    timer = null
    try {
      writeFileSync(path + '.tmp', JSON.stringify(value))
      renameSync(path + '.tmp', path)
    } catch { /* quitting anyway */ }
  })
  return {
    get: () => value,
    set(patch: Partial<T>) {
      value = { ...value, ...patch }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void flush().catch(() => {}), 500)
    },
  }
}
