// Image files on a board (docs/images.md): which types friday takes, how a type is told from the bytes, and the SVG
// sanitizer. Shared by the page (which decodes) and the main process (which stores). No DOM, no Node.

export type ImageKind = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'svg' | 'heic' | 'bmp' | 'ico' | 'tiff'

export const IMAGE_MIME: Record<ImageKind, string> = {
  png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  heic: 'image/heic', bmp: 'image/bmp', ico: 'image/x-icon', tiff: 'image/tiff',
}

export const IMAGE_EXT: Record<ImageKind, string> = {
  png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp', avif: 'avif', svg: 'svg', heic: 'heic', bmp: 'bmp', ico: 'ico', tiff: 'tiff',
}

/** What the file picker offers. Finder often gives HEIC and TIFF no MIME type, so extensions are listed too. */
export const IMAGE_ACCEPT = 'image/*,.png,.jpg,.jpeg,.gif,.webp,.avif,.svg,.heic,.heif,.bmp,.ico,.tif,.tiff'

/** Chromium cannot decode these: the main process converts them to PNG (macOS sips) before the page decodes them. */
export const NEEDS_CONVERT = new Set<ImageKind>(['heic', 'tiff'])

/** The types Claude and the other providers take as an image block (t3 PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES). */
export const AGENT_KINDS = new Set<ImageKind>(['png', 'jpeg', 'gif', 'webp'])

/** The long edge of the render copy: what the canvas draws and what an agent sees. t3 and Capy both use 2000. */
export const RENDER_EDGE = 2000
export const MAX_IMAGE_BYTES = 200 * 1024 * 1024
export const MAX_IMAGE_PIXELS = 100_000_000

/** A file id is the sha256 of its bytes, lower-case hex. */
export const isFileId = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n))

/** The image type of these bytes, from their first bytes, never from the name. Null: not an image friday takes. */
export function sniffImage(b: Uint8Array): ImageKind | null {
  if (b.length < 4) return null
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (ascii(b, 0, 4) === 'GIF8') return 'gif'
  if (ascii(b, 0, 4) === 'RIFF' && b.length >= 12 && ascii(b, 8, 4) === 'WEBP') return 'webp'
  if (b[0] === 0x42 && b[1] === 0x4d && b.length >= 26) return 'bmp'
  if (b[0] === 0 && b[1] === 0 && (b[2] === 1 || b[2] === 2) && b[3] === 0 && b.length >= 22) return 'ico'
  if ((ascii(b, 0, 4) === 'II*\0') || (ascii(b, 0, 4) === 'MM\0*')) return 'tiff'
  if (b.length >= 12 && ascii(b, 4, 4) === 'ftyp') {
    // ISO base media: the major brand, then the compatible brands up to the end of the ftyp box
    const size = Math.min(b.length, ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0 || 32, 256)
    const brands = [ascii(b, 8, 4)]
    for (let i = 16; i + 4 <= size; i += 4) brands.push(ascii(b, i, 4))
    if (brands.some((x) => x === 'avif' || x === 'avis')) return 'avif'
    if (brands.some((x) => ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(x))) return 'heic'
    return null
  }
  return looksLikeSvg(b) ? 'svg' : null
}

/**
 * The pixel size written in the file's header, read before any decode, so a 30,000 px PNG is refused before it takes
 * gigabytes of memory. PNG, JPEG, GIF, WebP and BMP; null for the rest (they are checked after the decode).
 */
export function headerSize(b: Uint8Array): { width: number; height: number } | null {
  const kind = sniffImage(b)
  const u16 = (i: number, le = false) => (le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1])
  const u32 = (i: number, le = false) => (le ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0 : ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0)
  if (kind === 'png' && b.length >= 24) return { width: u32(16), height: u32(20) }
  if (kind === 'gif' && b.length >= 10) return { width: u16(6, true), height: u16(8, true) }
  if (kind === 'bmp' && b.length >= 26) return { width: Math.abs(u32(18, true) | 0), height: Math.abs(u32(22, true) | 0) }
  if (kind === 'webp' && b.length >= 30) {
    const chunk = ascii(b, 12, 4)
    if (chunk === 'VP8X') return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) }
    if (chunk === 'VP8L') return { width: 1 + (u16(21, true) & 0x3fff), height: 1 + ((u32(21, true) >> 14) & 0x3fff) }
    if (chunk === 'VP8 ') return { width: u16(26, true) & 0x3fff, height: u16(28, true) & 0x3fff }
    return null
  }
  if (kind === 'jpeg') {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue }
      const m = b[i + 1]
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue }
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: u16(i + 7), height: u16(i + 5) }
      i += 2 + u16(i + 2)
    }
  }
  return null
}

function looksLikeSvg(b: Uint8Array) {
  let head = new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(0, 4096))
  head = head.replace(/^\uFEFF/, '').trimStart()
  if (!head.startsWith('<')) return false
  // past the XML declaration, comments and a doctype, the first element must be <svg
  head = head.replace(/^<\?xml[\s\S]*?\?>/, '').replace(/^(\s*<!--[\s\S]*?-->)*/, '').trimStart()
  head = head.replace(/^<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/i, '').replace(/^(\s*<!--[\s\S]*?-->)*/, '').trimStart()
  return /^<svg[\s>]/i.test(head)
}

/**
 * An SVG with what could run or reach out taken away: script and foreignObject (HTML inside SVG) elements, event
 * handler attributes, javascript: and external links, external stylesheets (@import, url(http…)), and a DOCTYPE with
 * entities (the billion-laughs file). friday never puts an SVG in the DOM: it is drawn as an image, which runs no
 * script and loads nothing. This is the second wall, so the stored file is also safe to open somewhere else.
 * Throws when the file is not an SVG friday can keep.
 */
export function sanitizeSvg(text: string): string {
  if (/<!ENTITY/i.test(text)) throw new Error('This SVG declares entities, which friday does not open.')
  let s = text.replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, '')
  for (const tag of ['script', 'foreignObject', 'iframe', 'embed', 'object', 'handler', 'listener']) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}\\s*>`, 'gi'), '').replace(new RegExp(`<${tag}\\b[^>]*/?>`, 'gi'), '')
  }
  // on* handlers, quoted or bare
  s = s.replace(/\s(on[a-z]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  // href and xlink:href: keep in-document (#id) and data:image links, drop the rest
  s = s.replace(/\s((?:xlink:)?href)\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, _a, _q, d1, d2) => {
    const v = String(d1 ?? d2 ?? '').trim().replace(/[\u0000-\u0020]/g, '')
    return v.startsWith('#') || /^data:image\/(png|jpe?g|gif|webp)[;,]/i.test(v) ? m : ''
  })
  s = s.replace(/@import[^;]*;?/gi, '').replace(/url\(\s*['"]?\s*(?:https?:|javascript:|\/\/)[^)]*\)/gi, 'none')
  s = s.replace(/javascript:/gi, '')
  if (!/<svg[\s>]/i.test(s)) throw new Error('This file is not an SVG.')
  return s
}

/** The size an SVG asks for, from width and height, else its viewBox; null when it names neither (draw it 300 x 150). */
export function svgSize(text: string): { width: number; height: number } | null {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0] ?? ''
  const attr = (n: string) => new RegExp(`\\s${n}\\s*=\\s*["']\\s*([0-9.]+)(px)?\\s*["']`, 'i').exec(tag)
  const w = attr('width'), h = attr('height')
  if (w && h && +w[1] > 0 && +h[1] > 0) return { width: +w[1], height: +h[1] }
  const vb = /\sviewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i.exec(tag)
  if (vb && +vb[1] > 0 && +vb[2] > 0) {
    const vw = +vb[1], vh = +vb[2]
    if (w && +w[1] > 0) return { width: +w[1], height: (+w[1] * vh) / vw }
    if (h && +h[1] > 0) return { width: (+h[1] * vw) / vh, height: +h[1] }
    return { width: vw, height: vh }
  }
  return null
}

/** The size a new image gets on the board: its own pixel size, fitted into max world units on its long side. */
export function fitImage(w: number, h: number, max = 640): { width: number; height: number } {
  const s = Math.min(1, max / Math.max(w, h, 1))
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) }
}

/** A file name for a toast: the middle of a very long one is cut, so the sentence still reads. */
export function shortName(name: string, max = 40): string {
  const n = name.replace(/\s+/g, ' ').trim() || 'This file'
  return n.length <= max ? n : n.slice(0, Math.ceil(max / 2) - 1) + '…' + n.slice(-Math.floor(max / 2))
}
