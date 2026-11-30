// A file on this Mac that an agent asks to put on the board (board_add_files): where its path points, and whether friday
// may take it. Only a regular file the person can read, not empty and within the import limit, the limit a drop has.
// What type it is, and whether friday takes that type, is the import's own check (renderer/canvas/imageImport.ts).
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { MAX_IMAGE_BYTES } from '../../shared/images'

export interface LocalFile { path: string; name: string; size: number }

/** An absolute path, ~/ for the home folder, or a path relative to base (the board's project folder). */
export function resolveLocalPath(raw: string, base: string | null): { path: string } | { reason: string } {
  const p = raw.trim()
  if (!p) return { reason: 'is an empty path' }
  if (p === '~' || p.startsWith('~/')) return { path: join(homedir(), p.slice(2)) }
  if (isAbsolute(p)) return { path: resolve(p) }
  if (!base) return { reason: 'is a relative path, and this board has no project folder: give the absolute path' }
  return { path: resolve(base, p) }
}

/** The file at raw, or the reason friday does not take it, as words that follow its path: "… is a folder". */
export async function checkLocalFile(raw: string, base: string | null): Promise<LocalFile | { reason: string }> {
  const at = resolveLocalPath(raw, base)
  if ('reason' in at) return at
  let st
  try {
    st = await stat(at.path)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return { reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'does not exist' : code === 'EACCES' || code === 'EPERM' ? 'cannot be read: permission denied' : 'cannot be read (' + (code ?? 'error') + ')' }
  }
  if (st.isDirectory()) return { reason: 'is a folder: name the files in it' }
  if (!st.isFile()) return { reason: 'is not a regular file' }
  try {
    await access(at.path, constants.R_OK)
  } catch {
    return { reason: 'cannot be read: permission denied' }
  }
  if (st.size === 0) return { reason: 'is empty' }
  if (st.size > MAX_IMAGE_BYTES) return { reason: 'is larger than 200 MB, the import limit' }
  return { path: at.path, name: basename(at.path), size: st.size }
}

/** A Jupyter notebook by its name: it becomes a notebook card, not a file card. */
export const isNotebookPath = (path: string) => /\.ipynb$/i.test(path)
