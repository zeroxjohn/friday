// The presigned upload (src/main/sync/upload.ts) against a real local HTTP server: the bytes and the length arrive as the
// url signs them, a 200 MiB file goes up with main's memory flat, and R2's answers map to the engine's outcomes.
import { createHash } from 'node:crypto'
import { closeSync, mkdtempSync, openSync, rmSync, writeSync, ftruncateSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { FileName } from '@friday/sync'
import { SyncClient } from '../src/main/sync/client'
import { nodeUpload } from '../src/main/sync/upload'

const root = mkdtempSync(join(tmpdir(), 'friday-upload-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A server that hashes what it gets and answers status; got: the last body's length, sha256 and content-length. */
async function server(status = 200) {
  const got = { length: 0, sha256: '', header: '' as string | undefined, headers: {} as IncomingMessage['headers'] }
  const s = createServer((req: IncomingMessage, res: ServerResponse) => {
    const hash = createHash('sha256')
    let length = 0
    req.on('data', (c: Buffer) => { hash.update(c); length += c.length })
    req.on('end', () => {
      Object.assign(got, { length, sha256: hash.digest('hex'), header: req.headers['content-length'], headers: req.headers })
      res.writeHead(status).end(status === 200 ? '' : '<Error><Code>SignatureDoesNotMatch</Code></Error>')
    })
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return { url: new URL('http://127.0.0.1:' + (s.address() as AddressInfo).port + '/bucket/key?X-Amz-Signature=x'), got, close: () => new Promise((r) => s.close(r)) }
}

describe('nodeUpload', () => {
  it('sends a file from disk byte for byte with its content-length, and memory does not grow with its size', async () => {
    // 512 MiB, sparse: on jxhn-station a streamed PUT raised this process's RSS by 51, 61, 103, 84 and 78 MiB for 50,
    // 200, 400, 1024 and 2048 MiB (garbage chunks the GC has not taken yet), and one read into memory by 285 MiB for
    // 200 MiB. So half the file's size tells the two apart with room on both sides.
    const SIZE = 512 * 1024 * 1024
    const path = join(root, 'big.bin')
    const fd = openSync(path, 'w')
    ftruncateSync(fd, SIZE)
    writeSync(fd, 'the end', SIZE - 7)
    closeSync(fd)
    const want = createHash('sha256')
    for (let i = 0; i < SIZE - 7; i += 1 << 24) want.update(Buffer.alloc(Math.min(1 << 24, SIZE - 7 - i)))
    want.update('the end')
    const s = await server()
    globalThis.gc?.()
    const before = process.memoryUsage().rss
    let peak = before
    const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 5)
    const res = await nodeUpload(s.url, { 'content-length': String(SIZE), 'x-amz-checksum-sha256': 'abc=' }, { path, size: SIZE })
    clearInterval(sample)
    await s.close()
    expect(res.status).toBe(200)
    expect(s.got).toMatchObject({ length: SIZE, sha256: want.digest('hex'), header: String(SIZE) })
    expect(s.got.headers['x-amz-checksum-sha256']).toBe('abc=')
    expect(s.got.headers['transfer-encoding']).toBeUndefined()
    expect(peak - before).toBeLessThan(SIZE / 2)
  })

  it('maps R2\'s answers: 2xx ok, 403 or 400 rejected, 413 too-large, 5xx and no connection offline; the token never goes', async () => {
    const name = FileName.parse('a'.repeat(64) + '.png')
    const outcome = async (status: number) => {
      const s = await server(status)
      const r = await new SyncClient('http://friday.test', async () => { throw new Error('the API is not called') }).upload({ name, url: s.url.href, method: 'PUT', headers: { 'content-length': '3' } }, new Uint8Array([1, 2, 3]))
      await s.close()
      expect(s.got.headers.authorization).toBeUndefined()
      return r
    }
    expect(await outcome(200)).toEqual({ kind: 'ok', value: null })
    expect(await outcome(403)).toEqual({ kind: 'rejected', code: 'bad-request' })
    expect(await outcome(400)).toEqual({ kind: 'rejected', code: 'bad-request' })
    expect(await outcome(413)).toEqual({ kind: 'rejected', code: 'too-large' })
    expect(await outcome(503)).toEqual({ kind: 'offline' })
    const s = await server()
    await s.close()
    expect(await new SyncClient('http://friday.test', fetch).upload({ name, url: s.url.href, method: 'PUT', headers: { 'content-length': '3' } }, new Uint8Array([1, 2, 3]))).toEqual({ kind: 'offline' })
  })
})
