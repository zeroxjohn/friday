// The page's way to the file store: put and convert over IPC, and the friday-file:// scheme for reading.
//   friday-file://<sha256>/display   what the canvas draws
//   friday-file://<sha256>/original  the bytes as stored (export uses it)
// The scheme is handled on friday's own session only, and an SVG is served with a policy that lets it run nothing.
// Responses allow CORS, and the page loads them as anonymous CORS images, so drawing one never taints the canvas.
import { dialog, protocol, session, type BrowserWindow } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { MAX_IMAGE_BYTES } from '../../shared/images'
import { CHANNELS } from '../../bridge/channels.mjs'
import type { FilePut } from '../../bridge/types'
import { handle } from '../ipc'
import type { FileStore } from './store'

export const FILE_SCHEME = 'friday-file'

/** Before app ready: a standard, secure scheme the page can load images from and fetch. */
export function registerFileScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])
}

const isPut = (a: unknown): a is FilePut => {
  const p = a as FilePut
  return !!p && typeof p === 'object' && p.bytes instanceof Uint8Array && typeof p.name === 'string' && typeof p.width === 'number' &&
    typeof p.height === 'number' && (p.render === undefined || p.render instanceof Uint8Array)
}
const isBytes = (a: unknown): a is Uint8Array => a instanceof Uint8Array

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'heic', 'heif', 'bmp', 'ico', 'tif', 'tiff']

/** The native open panel for images. An e2e run names its files in FRIDAY_E2E_PICK (one path per line) instead. */
async function pickImages(win: BrowserWindow | null) {
  let paths: string[]
  if (process.env.FRIDAY_E2E && process.env.FRIDAY_E2E_PICK) paths = process.env.FRIDAY_E2E_PICK.split('\n').filter(Boolean)
  else {
    if (!win) return []
    const r = await dialog.showOpenDialog(win, { title: 'Insert Image', buttonLabel: 'Insert', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }] })
    if (r.canceled) return []
    paths = r.filePaths
  }
  return Promise.all(paths.map(async (p) => {
    const size = (await stat(p)).size
    return { name: basename(p), size, bytes: size > 0 && size <= MAX_IMAGE_BYTES ? new Uint8Array(await readFile(p)) : null }
  }))
}

export function registerFiles(files: () => FileStore, partitions: string[], win: () => BrowserWindow | null) {
  handle(CHANNELS.files.put, isPut, (p) => files().put(p))
  handle(CHANNELS.files.convert, isBytes, (b) => files().convert(b))
  handle(CHANNELS.files.pick, (_: unknown): _ is unknown => true, () => pickImages(win()))
  for (const partition of partitions) {
    session.fromPartition(partition).protocol.handle(FILE_SCHEME, async (req) => {
      const u = new URL(req.url)
      const which = u.pathname.slice(1)
      if (which !== 'display' && which !== 'original') return new Response(null, { status: 404 })
      const f = await files().read(u.hostname, which)
      if (!f) return new Response(null, { status: 404 })
      return new Response(f.bytes as unknown as BodyInit, {
        headers: {
          'content-type': f.mime,
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
          // the canvas reads its own pixels back (thumbnails, export): an image it draws must not taint it
          'access-control-allow-origin': '*',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        },
      })
    })
  }
}
