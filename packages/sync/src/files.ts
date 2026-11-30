import { z } from 'zod'
import { LIMITS } from './protocol'

/**
 * The files of a board (docs/sync.md 2.6): what a device keeps in userData/attachments for one image or document,
 * named by the sha256 of the original's bytes. The extracted text (<sha256>-text.txt) is cheap to make again and does
 * not sync. The cloud keeps each user's files apart: the same bytes from two users are two files.
 */

/**
 * The content type of each original, by its extension (apps/desktop/src/shared/images.ts and docs.ts). ipynb is one
 * version of a scratch notebook (docs/sync.md 3.2).
 */
export const ORIGINAL_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  tiff: 'image/tiff',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  ppt: 'application/vnd.ms-powerpoint',
  odp: 'application/vnd.oasis.opendocument.presentation',
  xls: 'application/vnd.ms-excel',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  pdf: 'application/pdf',
  ipynb: 'application/x-ipynb+json',
} as const

const NAME = new RegExp(`^([0-9a-f]{64})(?:\\.(${Object.keys(ORIGINAL_TYPES).join('|')})|(-render\\.webp|-p[1-9][0-9]{0,2}\\.png|-converted\\.pdf)|-pages\\.json)$`)

/**
 * One file: the original <sha256>.<ext>, the render copy <sha256>-render.webp, a page image <sha256>-p<N>.png, an
 * Office document's PDF <sha256>-converted.pdf (made by LibreOffice) or the page list <sha256>-pages.json. Nothing else names a file, so a name never leaves the user's folder in the bucket.
 */
export const FileName = z.string().regex(NAME).brand<'FileName'>()
export type FileName = z.infer<typeof FileName>

/**
 * What a name says about its file. sha256 is set for an original only: its bytes must hash to it. A derived file is
 * made from the original by each device, so any device's copy will do.
 */
export function fileKind(name: FileName): { sha256: string | null; contentType: string } {
  const [, hash, ext, image] = NAME.exec(name)!
  if (ext) return { sha256: hash, contentType: ORIGINAL_TYPES[ext as keyof typeof ORIGINAL_TYPES] }
  if (image) return { sha256: null, contentType: image.endsWith('.webp') ? 'image/webp' : image.endsWith('.pdf') ? 'application/pdf' : 'image/png' }
  return { sha256: null, contentType: 'application/json' }
}

/** One file a device wants to send, with its size in bytes: the size goes into the upload url's signature. */
export const FileToSend = z.object({ name: FileName, size: z.number().int().min(1).refine((n) => n <= LIMITS.fileBytes, 'over LIMITS.fileBytes') })
export type FileToSend = z.infer<typeof FileToSend>

/**
 * names: a build that sends every file through the Worker (each url is PUT /v1/files/:name). files: a build that can
 * send to a presigned R2 url; the server answers one when it has R2 keys, else the Worker url. Exactly one of the two.
 */
export const FilesCheckRequest = z.union([
  z.strictObject({ names: z.array(FileName).max(LIMITS.checkNames) }),
  z.strictObject({ files: z.array(FileToSend).max(LIMITS.checkNames) }),
])
export type FilesCheckRequest = z.infer<typeof FilesCheckRequest>

/**
 * Where to send one missing file. No headers: the Worker's own PUT /v1/files/:name, with the account's token. headers:
 * a presigned R2 url, valid for a few minutes. The PUT sends exactly these headers and the file's bytes, and no token;
 * then POST /v1/files/:name tells the Worker, which checks the object and records the file.
 */
export const FileTarget = z.object({ name: FileName, url: z.url(), method: z.literal('PUT'), headers: z.record(z.string(), z.string()).optional() })
export type FileTarget = z.infer<typeof FileTarget>

/** missing: the names this user does not have yet, each once, in request order. usedBytes counts every file once. */
export const FilesCheckResponse = z.object({
  missing: z.array(FileTarget),
  usedBytes: z.number().int().min(0),
  quotaBytes: z.number().int().min(0),
})
export type FilesCheckResponse = z.infer<typeof FilesCheckResponse>

/** The answer to an upload: the file as stored. A second upload of a name answers the same and changes nothing. */
export const FileStored = z.object({ name: FileName, size: z.number().int().min(1) })
export type FileStored = z.infer<typeof FileStored>
