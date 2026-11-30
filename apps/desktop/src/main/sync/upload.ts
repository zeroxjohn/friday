import { createReadStream } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

/** What a presigned PUT sends: a file on disk, read as it goes, or bytes already in memory (a notebook version). */
export type Source = { path: string; size: number } | Uint8Array
/** The answer: its status and the start of its body, for the log. A network failure rejects. */
export type Upload = (url: URL, headers: Record<string, string>, body: Source) => Promise<{ status: number; text: string }>

/** No byte either way for this long: the upload is given up and tried again later. */
const IDLE_MS = 60_000

/**
 * One PUT to a presigned R2 url (docs/sync.md 3.1), through Node's http, not net.fetch. net.fetch reads a whole body
 * into memory before it sends it, and it sends a stream only chunked, which a presigned PutObject refuses. Here the
 * file is piped from disk with the content-length the url signs, so main's memory stays flat whatever the size.
 * Node's own TLS reaches R2's S3 endpoint from every network friday was tried on; the token never goes this way.
 */
export const nodeUpload: Upload = (url, headers, body) => new Promise((resolve, reject) => {
  const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, { method: 'PUT', headers }, (res) => {
    let text = ''
    res.setEncoding('utf8')
    res.on('data', (c: string) => { if (text.length < 2000) text += c })
    res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    res.on('error', reject)
  })
  req.on('error', reject)
  req.setTimeout(IDLE_MS, () => req.destroy(new Error('the upload stalled')))
  if (body instanceof Uint8Array) return void req.end(body)
  const file = createReadStream(body.path, { start: 0, end: body.size - 1 })
  file.on('error', (e) => req.destroy(e))
  file.pipe(req)
})
