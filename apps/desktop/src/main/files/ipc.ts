// The page's way to the file store: put and convert over IPC, and the friday-file:// scheme for reading.
//   friday-file://<sha256>/display   what the canvas draws
//   friday-file://<sha256>/original  the bytes as stored (export uses it)
//   friday-file://<sha256>/p<N>      a document's page image (docs/files.md); its display is page 1
// The scheme is handled on friday's own session only, and an SVG is served with a policy that lets it run nothing.
// Responses allow CORS, and the page loads them as anonymous CORS images, so drawing one never taints the canvas.
import { dialog, protocol, session, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { MAX_IMAGE_BYTES } from '../../shared/images'
import { DOC_EXTENSIONS } from '../../shared/docs'
import { CHANNELS } from '../../bridge/channels.mjs'
import type { DocPut, FilePut } from '../../bridge/types'
import { handle } from '../ipc'
import { findSoffice } from './preview'
import type { FileStore, FileView } from './store'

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
const isDocPut = (a: unknown): a is DocPut => !!a && typeof a === 'object' && (a as DocPut).bytes instanceof Uint8Array && typeof (a as DocPut).name === 'string'
const isOpen = (a: unknown): a is { id: string; name: string } => !!a && typeof a === 'object' && typeof (a as { id: unknown }).id === 'string' && typeof (a as { name: unknown }).name === 'string'

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'heic', 'heif', 'bmp', 'ico', 'tif', 'tiff']

/** The native open panel for images and documents. An e2e run names its files in FRIDAY_E2E_PICK (one path per line) instead. */
async function pickImages(win: BrowserWindow | null) {
  let paths: string[]
  if (process.env.FRIDAY_E2E && process.env.FRIDAY_E2E_PICK) paths = process.env.FRIDAY_E2E_PICK.split('\n').filter(Boolean)
  else {
    if (!win) return []
    const r = await dialog.showOpenDialog(win, {
      title: 'Insert', buttonLabel: 'Insert', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images and documents', extensions: [...IMAGE_EXTENSIONS, ...DOC_EXTENSIONS] }, { name: 'Images', extensions: IMAGE_EXTENSIONS }, { name: 'Documents', extensions: DOC_EXTENSIONS }],
    })
    if (r.canceled) return []
    paths = r.filePaths
  }
  return Promise.all(paths.map(async (p) => {
    const size = (await stat(p)).size
    return { name: basename(p), size, bytes: size > 0 && size <= MAX_IMAGE_BYTES ? new Uint8Array(await readFile(p)) : null }
  }))
}

/**
 * Bytes main read for the page to import (board_add_files), by a one-time token: the page can take only what main
 * staged, never a path of its choice. A token not taken within a minute is dropped.
 */
const staged = new Map<string, Uint8Array>()
export function stageBytes(bytes: Uint8Array): string {
  const token = randomUUID()
  staged.set(token, bytes)
  setTimeout(() => staged.delete(token), 60_000).unref()
  return token
}

export function registerFiles(files: () => FileStore, partitions: string[], win: () => BrowserWindow | null) {
  handle(CHANNELS.files.put, isPut, (p) => files().put(p))
  handle(CHANNELS.files.convert, isBytes, (b) => files().convert(b))
  handle(CHANNELS.files.pick, (_: unknown): _ is unknown => true, () => pickImages(win()))
  handle(CHANNELS.files.putDoc, isDocPut, (p) => files().putDoc(p))
  handle(CHANNELS.files.preview, (a: unknown): a is string => typeof a === 'string', (id) => files().docPreview(id))
  handle(CHANNELS.files.staged, (a: unknown): a is string => typeof a === 'string', (token) => {
    const bytes = staged.get(token)
    staged.delete(token)
    if (!bytes) throw new Error('is no longer there to read')
    return bytes
  })
  handle(CHANNELS.files.converter, (_: unknown): _ is unknown => true, () => !!findSoffice())
  // the Quick Look panel on a copy under the file's own name, as for open; an e2e run records it (FRIDAY_E2E_PREVIEWED)
  handle(CHANNELS.files.quickLook, isOpen, async ({ id, name }) => {
    const path = await files().openCopy(id, name)
    if (!path) return { error: 'This file is no longer in friday’s store.' }
    if (process.env.FRIDAY_E2E) { process.env.FRIDAY_E2E_PREVIEWED = path; return { error: null } }
    const w = win()
    if (!w) return { error: 'friday has no window to show the preview in.' }
    w.previewFile(path, name)
    return { error: null }
  })
  // an e2e run records the copy it would open (FRIDAY_E2E_OPENED) and opens nothing
  handle(CHANNELS.files.open, isOpen, async ({ id, name }) => {
    const path = await files().openCopy(id, name)
    if (!path) return { error: 'This file is no longer in friday’s store.' }
    if (process.env.FRIDAY_E2E) { process.env.FRIDAY_E2E_OPENED = path; return { error: null } }
    const err = await shell.openPath(path)
    return { error: err ? 'No app on this Mac opens this file.' : null }
  })
  for (const partition of partitions) {
    session.fromPartition(partition).protocol.handle(FILE_SCHEME, async (req) => {
      const u = new URL(req.url)
      const which = u.pathname.slice(1)
      if (which !== 'display' && which !== 'original' && !/^p[1-9][0-9]*$/.test(which)) return new Response(null, { status: 404 })
      const f = await files().read(u.hostname, which as FileView)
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
