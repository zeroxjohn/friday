import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { normalizeElement } from '../src/main/coordinator/elements'
import { compactScene } from '../src/main/coordinator/scene'
import { boardImageTool, FileStore } from '../src/main/files/store'
import { startBoardMcp } from '../src/main/mcp/server'
import { fitImage, headerSize, isFileId, sanitizeSvg, shortName, sniffImage, svgSize } from '../src/shared/images'

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const bytes = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)))
const pad = (b: Uint8Array, n = 40) => { const out = new Uint8Array(Math.max(n, b.length)); out.set(b); return out }
const WEBP = pad(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '))

describe('sniffImage', () => {
  it('tells every type friday takes from its first bytes, never from a name', () => {
    expect(sniffImage(PNG)).toBe('png')
    expect(sniffImage(pad(bytes([0xff, 0xd8, 0xff, 0xe0])))).toBe('jpeg')
    expect(sniffImage(pad(bytes('GIF89a')))).toBe('gif')
    expect(sniffImage(WEBP)).toBe('webp')
    expect(sniffImage(pad(bytes([0, 0, 0, 0x1c], 'ftypavif', [0, 0, 0, 0], 'mif1')))).toBe('avif')
    expect(sniffImage(pad(bytes([0, 0, 0, 0x18], 'ftypheic', [0, 0, 0, 0], 'mif1')))).toBe('heic')
    expect(sniffImage(pad(bytes([0, 0, 0, 0x18], 'ftypmif1', [0, 0, 0, 0], 'heic')))).toBe('heic')
    expect(sniffImage(pad(bytes('BM')))).toBe('bmp')
    expect(sniffImage(pad(bytes([0, 0, 1, 0, 1, 0])))).toBe('ico')
    expect(sniffImage(pad(bytes('II*', [0])))).toBe('tiff')
    expect(sniffImage(pad(bytes('MM', [0], '*')))).toBe('tiff')
    expect(sniffImage(bytes('<?xml version="1.0"?>\n<!-- hi -->\n<!DOCTYPE svg>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('svg')
  })

  it('refuses what is not an image: empty, text, PDF, MP4, HTML', () => {
    expect(sniffImage(new Uint8Array())).toBeNull()
    expect(sniffImage(bytes('hello world'))).toBeNull()
    expect(sniffImage(pad(bytes('%PDF-1.7')))).toBeNull()
    expect(sniffImage(pad(bytes([0, 0, 0, 0x18], 'ftypisom')))).toBeNull()
    expect(sniffImage(bytes('<html><svg></svg></html>'))).toBeNull()
  })
})

describe('sanitizeSvg', () => {
  it('takes away scripts, handlers, foreignObject and outside links, and keeps the drawing', () => {
    const out = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" width="10" height="10">
      <script>alert(2)</script><script href="x.js"/><foreignObject><iframe src="https://x"></iframe></foreignObject>
      <style>@import url(https://evil/a.css); rect { fill: url(http://evil/p) }</style>
      <a href="javascript:alert(3)"><rect id="r" width="5" height="5" onclick='x()'/></a>
      <use xlink:href="#r"/><image href="https://evil/p.png"/><image href="data:image/png;base64,AAAA"/>
    </svg>`)
    for (const bad of ['<script', 'onload', 'onclick', 'foreignObject', 'iframe', 'javascript:', 'https://evil', 'http://evil', '@import']) expect(out).not.toContain(bad)
    expect(out).toContain('<rect id="r"')
    expect(out).toContain('xlink:href="#r"')
    expect(out).toContain('data:image/png;base64,AAAA')
  })

  it('refuses entities (the billion-laughs file) and a file that is not an SVG', () => {
    expect(() => sanitizeSvg('<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>')).toThrow(/entities/)
    expect(() => sanitizeSvg('<html></html>')).toThrow()
  })
})

describe('sizes', () => {
  it('reads the size an SVG asks for', () => {
    expect(svgSize('<svg width="120" height="80px">')).toEqual({ width: 120, height: 80 })
    expect(svgSize('<svg viewBox="0 0 24 12">')).toEqual({ width: 24, height: 12 })
    expect(svgSize('<svg width="48" viewBox="0 0 24 12">')).toEqual({ width: 48, height: 24 })
    expect(svgSize('<svg>')).toBeNull()
  })

  it('reads the pixel size from a header before any decode', () => {
    expect(headerSize(PNG)).toEqual({ width: 1, height: 1 })
    const big = pad(bytes([0x89], 'PNG', [13, 10, 26, 10, 0, 0, 0, 13], 'IHDR', [0, 0, 0x75, 0x30, 0, 0, 0x75, 0x30]))
    expect(headerSize(big)).toEqual({ width: 30000, height: 30000 })
    expect(headerSize(pad(bytes('GIF89a', [0x40, 0x01, 0xf0, 0x00])))).toEqual({ width: 320, height: 240 })
    const jpeg = pad(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x01, 0xe0, 0x02, 0x80]))
    expect(headerSize(jpeg)).toEqual({ width: 640, height: 480 })
  })

  it('fits a new image into 640 world units and cuts a long name in the middle', () => {
    expect(fitImage(6000, 4000)).toEqual({ width: 640, height: 427 })
    expect(fitImage(100, 50)).toEqual({ width: 100, height: 50 })
    const long = 'a'.repeat(300) + '.png'
    expect(shortName(long)).toHaveLength(40)
    expect(shortName(long).endsWith('.png')).toBe(true)
  })
})

describe('FileStore', () => {
  const store = () => new FileStore(join(mkdtempSync(join(tmpdir(), 'friday-files-')), 'attachments'))

  it('keeps an image once under the sha256 of its bytes, t3-style <id>.<ext>', async () => {
    const s = store()
    const a = await s.put({ bytes: PNG, name: 'Screenshot 2026-11-25 at 9.12.03 AM.png', width: 1, height: 1 })
    const b = await s.put({ bytes: PNG, name: 'copy.png', width: 1, height: 1 })
    expect(isFileId(a.id)).toBe(true)
    expect(b).toEqual(a)
    expect(a).toMatchObject({ kind: 'png', mimeType: 'image/png', size: PNG.length, render: false })
    expect(readdirSync(s.root)).toEqual([a.id + '.png'])
    expect(s.path(a.id, 'display')?.path).toBe(join(s.root, a.id + '.png'))
    expect(s.path(a.id, 'agent')?.mime).toBe('image/png')
  })

  it('adds a render copy later, and the canvas and agents use it', async () => {
    const s = store()
    const a = await s.put({ bytes: PNG, name: 'x.png', width: 1, height: 1 })
    const b = await s.put({ bytes: PNG, name: 'x.png', width: 1, height: 1, render: WEBP })
    expect(b.id).toBe(a.id)
    expect(b.render).toBe(true)
    expect(s.path(a.id, 'display')?.mime).toBe('image/webp')
    expect(s.path(a.id, 'agent')?.path).toBe(join(s.root, a.id + '-render.webp'))
    expect(s.path(a.id, 'original')?.mime).toBe('image/png')
  })

  it('stores an SVG sanitized, and draws it from its own file', async () => {
    const s = store()
    const f = await s.put({ bytes: bytes('<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><script>x()</script></svg>'), name: 'x.svg', width: 300, height: 150, render: WEBP })
    const text = readFileSync(join(s.root, f.id + '.svg'), 'utf8')
    expect(text).not.toContain('script')
    expect(text).not.toContain('onload')
    expect(s.path(f.id, 'display')?.mime).toBe('image/svg+xml')
    expect(s.path(f.id, 'agent')?.mime).toBe('image/webp')
  })

  it('refuses empty, unknown and oversized files, and ids that are not hashes', async () => {
    const s = store()
    await expect(s.put({ bytes: new Uint8Array(), name: 'empty.png', width: 1, height: 1 })).rejects.toThrow('is empty')
    await expect(s.put({ bytes: bytes('%PDF-1.7 ...'), name: 'a.pdf', width: 1, height: 1 })).rejects.toThrow('not an image')
    await expect(s.put({ bytes: PNG, name: 'x.png', width: 20000, height: 20000 })).rejects.toThrow('megapixels')
    await expect(s.put({ bytes: PNG, name: 'x.png', width: 1, height: 1, render: PNG.slice(0, 3) })).rejects.toThrow('render copy')
    expect(s.get('../../etc/passwd')).toBeNull()
    expect(s.path('a'.repeat(64), 'display')).toBeNull()
  })

  it('deletes an unfinished write after an hour, and nothing else', async () => {
    const s = store()
    const f = await s.put({ bytes: PNG, name: 'x.png', width: 1, height: 1 })
    const part = join(s.root, f.id + '.png.123.part')
    writeFileSync(part, 'x')
    const old = (Date.now() - 2 * 3600_000) / 1000
    utimesSync(part, old, old)
    expect(s.sweepPartial()).toBe(1)
    expect(readdirSync(s.root)).toEqual([f.id + '.png'])
  })
})

describe('agents and images', () => {
  const IMG = { id: 'shot', type: 'image', x: 10, y: 20, width: 320, height: 200, angle: 0, fileId: 'f'.repeat(64), status: 'saved', scale: [1, 1], name: 'Screenshot.png', mimeType: 'image/png', sizeBytes: 9000 }

  it('board_read lists an image with its size and file reference', () => {
    const scene = compactScene(3, [IMG])
    expect(scene.elements[0]).toMatchObject({ id: 'shot', type: 'image', x: 10, y: 20, w: 320, h: 200, image: { fileId: 'f'.repeat(64), name: 'Screenshot.png', mimeType: 'image/png' } })
  })

  it('an agent patch moves an image and keeps its file', () => {
    const moved = normalizeElement({ id: 'shot', x: 99, fileId: 'e'.repeat(64) }, IMG)
    expect(moved).toMatchObject({ type: 'image', x: 99, width: 320, fileId: 'f'.repeat(64), status: 'saved', scale: [1, 1], mimeType: 'image/png' })
  })

  it('board_image returns the picture as an MCP image block', async () => {
    const files = new FileStore(join(mkdtempSync(join(tmpdir(), 'friday-files-')), 'attachments'))
    const f = await files.put({ bytes: PNG, name: 'x.png', width: 1, height: 1 })
    const mcp = await startBoardMcp({ discoveryFile: null, dispatch: async (c) => (c.name === 'board_image' ? boardImageTool(files, c.args) : { text: 'no', isError: true }) })
    const client = new Client({ name: 'images-test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: mcp.headers() } }))
    try {
      const ok = await client.callTool({ name: 'board_image', arguments: { fileId: f.id } }) as { content: { type: string; data?: string; mimeType?: string }[]; isError?: boolean }
      expect(ok.isError).toBe(false)
      expect(ok.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
      expect(Buffer.from(ok.content[1].data!, 'base64')).toEqual(Buffer.from(PNG))
      const missing = await client.callTool({ name: 'board_image', arguments: { fileId: 'a'.repeat(64) } }) as { isError?: boolean }
      expect(missing.isError).toBe(true)
    } finally {
      await client.close()
      await mcp.close()
    }
  })
})
