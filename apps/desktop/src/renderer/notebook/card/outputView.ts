// What a notebook card shows for each Jupyter output, as pure functions so they are tested without a page. Kernels print
// ANSI colour codes and HTML from any library, so text is parsed into token-coloured spans, and HTML is rebuilt from an
// allowlist (spec §2 risk 7: no scripts, no event handlers, no iframes) before it reaches innerHTML. HTML that only works
// with its scripts or styles (plotly, a matplotlib animation, a pandas Styler) goes to a sandboxed frame on its own origin
// instead (Outputs.tsx OutputFrame, main/notebook/frame.ts), where it cannot reach the page.
import { missingModule, pypiName, type MimeBundle, type NbOutput } from '../../../shared/notebook'
import { appendStream, termText } from '../../../shared/streamText'

export type AnsiColor = 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white'
export interface AnsiSpan { text: string; fg: AnsiColor | null; bg: AnsiColor | null; bold: boolean; italic: boolean; underline: boolean }

const COLORS: AnsiColor[] = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const ESC = /\x1b(?:\[([0-9;?]*)([A-Za-z])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Za-z0-9]|[=>78])/g
const PLAIN = { fg: null as AnsiColor | null, bg: null as AnsiColor | null, bold: false, italic: false, underline: false }

/** Text with its ANSI escapes read into styled spans: SGR colours and weights kept, every other escape dropped. */
export function parseAnsi(text: string): AnsiSpan[] {
  const spans: AnsiSpan[] = []
  let style = PLAIN
  let at = 0
  const push = (s: string) => {
    if (!s) return
    const last = spans.at(-1)
    if (last && last.fg === style.fg && last.bg === style.bg && last.bold === style.bold && last.italic === style.italic && last.underline === style.underline) last.text += s
    else spans.push({ text: s, ...style })
  }
  for (const m of text.matchAll(ESC)) {
    push(text.slice(at, m.index))
    at = m.index + m[0].length
    if (m[2] !== 'm') continue
    const codes = (m[1] || '0').split(';').map((c) => (c === '' ? 0 : Number(c)))
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      if (c === 0) style = PLAIN
      else if (c === 1) style = { ...style, bold: true }
      else if (c === 3) style = { ...style, italic: true }
      else if (c === 4) style = { ...style, underline: true }
      else if (c === 22) style = { ...style, bold: false }
      else if (c === 23) style = { ...style, italic: false }
      else if (c === 24) style = { ...style, underline: false }
      else if (c >= 30 && c <= 37) style = { ...style, fg: COLORS[c - 30] }
      else if (c >= 90 && c <= 97) style = { ...style, fg: COLORS[c - 90] }
      else if (c === 39) style = { ...style, fg: null }
      else if (c >= 40 && c <= 47) style = { ...style, bg: COLORS[c - 40] }
      else if (c >= 100 && c <= 107) style = { ...style, bg: COLORS[c - 100] }
      else if (c === 49) style = { ...style, bg: null }
      else if (c === 38 || c === 48) {
        const key = c === 38 ? 'fg' : 'bg'
        if (codes[i + 1] === 5) { const k = codes[i + 2]; style = { ...style, [key]: k < 16 ? COLORS[k % 8] : null }; i += 2 }
        else if (codes[i + 1] === 2) { style = { ...style, [key]: null }; i += 4 }
      }
    }
  }
  push(text.slice(at))
  return spans
}

export const stripAnsi = (text: string) => parseAnsi(text).map((s) => s.text).join('')

/** A span's classes in notebook.css, where each ANSI colour maps to a token. */
export const ansiClass = (s: AnsiSpan) =>
  [s.fg && 'nb-fg-' + s.fg, s.bg && 'nb-bg-' + s.bg, s.bold && 'nb-b', s.italic && 'nb-i', s.underline && 'nb-u'].filter(Boolean).join(' ')

/** A terminal's view of \r: each line keeps what was written after its last carriage return (progress bars). */
export function applyCarriageReturns(text: string): string {
  if (!text.includes('\r')) return text
  return text.replace(/\r\n/g, '\n').split('\n').map((l) => l.slice(l.lastIndexOf('\r') + 1)).join('\n')
}

/** A cell's outputs with one more appended: consecutive stream text of the same name joins one block, as in Jupyter. */
export function appendOutput(outputs: readonly NbOutput[], o: NbOutput): NbOutput[] {
  const last = outputs.at(-1)
  if (o.output_type === 'stream' && last?.output_type === 'stream' && last.name === o.name) return [...outputs.slice(0, -1), { ...last, text: appendStream(last.text, o.text) }]
  return [...outputs, o.output_type === 'stream' ? { ...o, text: appendStream('', o.text) } : o]
}

/** The most lines a stream shows until Show all: a loop that prints 100k lines must not make 100k lines of DOM. */
export const STREAM_LINES = 2000

/** The tail of a long text: its last n lines, and how many lines come before them. */
export function lastLines(text: string, n: number): { text: string; hidden: number } {
  let at = text.endsWith('\n') ? text.length - 1 : text.length
  for (let k = 0; k < n && at > 0; k++) at = text.lastIndexOf('\n', at - 1)
  if (at <= 0) return { text, hidden: 0 }
  let hidden = 0
  for (let i = text.indexOf('\n'); i >= 0 && i <= at; i = text.indexOf('\n', i + 1)) hidden++
  return { text: text.slice(at + 1), hidden }
}

export type OutputView =
  | { kind: 'text'; text: string; stderr: boolean }
  /** stdout or stderr as a terminal shows it: progress bars overwritten, colours kept. hidden: lines before the shown tail. */
  | { kind: 'stream'; spans: AnsiSpan[]; lines: number; hidden: number; stderr: boolean }
  | { kind: 'error'; ename: string; evalue: string; traceback: AnsiSpan[]; install: string | null }
  | { kind: 'image'; src: string; width: number | null; height: number | null }
  | { kind: 'html'; html: string }
  | { kind: 'frame'; html: string }
  | { kind: 'latex'; tex: string }
  | { kind: 'empty' }

/** nbformat stores a mime value as a string or a list of lines. */
export const mimeText = (v: unknown): string => (Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v, null, 2))

export const PLOTLY_MIME = 'application/vnd.plotly.v1+json'

/** JupyterLab's order: the richest form a kernel sent that the card can draw. */
const ORDER = [PLOTLY_MIME, 'text/html', 'image/png', 'image/jpeg', 'image/svg+xml', 'text/latex', 'text/plain'] as const

/**
 * The size an image asks to be shown at, in CSS px: matplotlib's retina PNGs are drawn at twice their size and say their
 * size in the output's metadata (Jupyter's convention), so they are sharp on a Retina screen and not twice as big.
 */
function imageSize(meta: unknown): { width: number | null; height: number | null } {
  const m = (meta && typeof meta === 'object' ? meta : {}) as Record<string, unknown>
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
  return { width: n(m.width), height: n(m.height) }
}

/** HTML that needs what the allowlist drops to work: scripts, media, a canvas, a stylesheet (pandas' own <style scoped> on a plain table does not count). */
export const needsFrame = (html: string) => /<(script|video|audio|canvas|iframe|object|embed|link)\b/i.test(html) || /<style\b(?![^>]*\bscoped\b)/i.test(html)

function bundleView(data: MimeBundle, metadata: Record<string, unknown> = {}): OutputView {
  for (const mime of ORDER) {
    if (!(mime in data)) continue
    if (mime === PLOTLY_MIME) return { kind: 'frame', html: plotlyHtml(data[mime]) }
    const v = mimeText(data[mime])
    if (mime === 'text/html') {
      const html = sanitizeHtml(v)
      // a frame for HTML that shows something (markup, or media), else the next form: a script alone draws nothing
      if (needsFrame(v) && (html.trim() || /<(video|audio|canvas|iframe|object|embed)\b/i.test(v))) return { kind: 'frame', html: v }
      if (html.trim()) return { kind: 'html', html }
    }
    else if (mime === 'image/png' || mime === 'image/jpeg') return { kind: 'image', src: 'data:' + mime + ';base64,' + v.replace(/\s/g, ''), ...imageSize(metadata[mime]) }
    // an SVG shown as an image runs no script and loads nothing
    else if (mime === 'image/svg+xml') return { kind: 'image', src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(v), ...imageSize(metadata[mime]) }
    else if (mime === 'text/latex') return { kind: 'latex', tex: latexBody(v) }
    else return { kind: 'text', text: stripAnsi(applyCarriageReturns(v)), stderr: false }
  }
  return { kind: 'empty' }
}

/** What one output draws as. */
export function outputView(o: NbOutput, all = false): OutputView {
  if (o.output_type === 'stream') {
    const tail = all ? { text: o.text, hidden: 0 } : lastLines(o.text, STREAM_LINES)
    const text = termText(tail.text).replace(/\n$/, '')
    return { kind: 'stream', spans: parseAnsi(text), lines: tail.hidden + text.split('\n').length, hidden: tail.hidden, stderr: o.name === 'stderr' }
  }
  if (o.output_type === 'error') {
    const mod = missingModule(o)
    const traceback = o.traceback.length ? o.traceback.join('\n') : o.ename + ': ' + o.evalue
    return { kind: 'error', ename: o.ename, evalue: o.evalue, traceback: parseAnsi(traceback), install: mod ? pypiName(mod) : null }
  }
  return bundleView(o.data, o.metadata)
}

/** plotly.js for plotly's own mime type (what fig.show() sends in a kernel), the version plotly 6 and 7 ship. */
export const PLOTLY_JS = 'https://cdn.plot.ly/plotly-4.1.1.min.js'

/** A page that draws a plotly figure spec (data, layout, config) at the frame's width. */
export function plotlyHtml(spec: unknown): string {
  const json = JSON.stringify(spec ?? {}).replace(/</g, '\\u003c')
  return '<div id="plot"></div><script src="' + PLOTLY_JS + '"></script><script>var s = ' + json + ';' +
    'Plotly.newPlot("plot", s.data || [], Object.assign({ autosize: true }, s.layout || {}), Object.assign({ responsive: true, displaylogo: false }, s.config || {}))</script>'
}

/** The TeX inside a text/latex value: its $$…$$, \[…\], \(…\) or $…$ delimiters removed. */
export function latexBody(v: string): string {
  const t = v.trim()
  for (const [a, b] of [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']]) {
    if (t.length >= a.length + b.length && t.startsWith(a) && t.endsWith(b)) return t.slice(a.length, t.length - b.length).trim()
  }
  return t
}

const TAGS = new Set([
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col', 'div', 'span', 'p', 'br', 'hr', 'b', 'i',
  'strong', 'em', 'u', 's', 'code', 'pre', 'kbd', 'samp', 'var', 'sub', 'sup', 'small', 'mark', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'img', 'details', 'summary', 'abbr',
])
const VOID = new Set(['br', 'hr', 'img', 'col', 'wbr'])
/** Tags whose content is code or another document, never text to show. */
const SKIP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'textarea', 'title', 'select', 'frame', 'frameset', 'noembed', 'xmp', 'plaintext', 'head'])
const ATTRS = new Set(['title', 'align', 'valign', 'colspan', 'rowspan', 'scope', 'alt', 'width', 'height'])
const escAttr = (v: string) => v.replace(/&(?![a-zA-Z][a-zA-Z0-9]*;|#[0-9]+;|#x[0-9a-fA-F]+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const IMG_SRC = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i

/**
 * HTML rebuilt from an allowlist: every tag in the result is one this function wrote, with only layout attributes, so no
 * script, style, link, event handler or frame survives however the input is written. Text keeps its entities, and a stray
 * < becomes &lt;. Images load only from data:image/png, jpeg, gif or webp.
 */
export function sanitizeHtml(html: string): string {
  let out = ''
  let i = 0
  const n = html.length
  while (i < n) {
    const lt = html.indexOf('<', i)
    out += (lt < 0 ? html.slice(i) : html.slice(i, lt)).replace(/>/g, '&gt;')
    if (lt < 0) break
    i = lt
    if (html.startsWith('<!--', i)) { const e = html.indexOf('-->', i + 4); i = e < 0 ? n : e + 3; continue }
    if (html[i + 1] === '!' || html[i + 1] === '?') { const e = html.indexOf('>', i); i = e < 0 ? n : e + 1; continue }
    const close = html[i + 1] === '/'
    const m = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(html.slice(i + (close ? 2 : 1), i + 40))
    if (!m) { out += '&lt;'; i++; continue }
    const name = m[0].toLowerCase()
    i += (close ? 2 : 1) + m[0].length
    const attrs: [string, string][] = []
    let selfClose = false
    while (i < n) {
      while (i < n && /[\s/]/.test(html[i])) { if (html[i] === '/') selfClose = true; i++ }
      if (i >= n) break
      if (html[i] === '>') { i++; break }
      selfClose = false
      const an = /^[^\s/>][^\s=/>]*/.exec(html.slice(i, i + 200))![0]
      i += an.length
      while (i < n && /\s/.test(html[i])) i++
      let value = ''
      if (html[i] === '=') {
        i++
        while (i < n && /\s/.test(html[i])) i++
        const q = html[i]
        if (q === '"' || q === "'") { const e = html.indexOf(q, i + 1); value = html.slice(i + 1, e < 0 ? n : e); i = e < 0 ? n : e + 1 }
        else { const v = /^[^\s>]*/.exec(html.slice(i))![0]; value = v; i += v.length }
      }
      attrs.push([an.toLowerCase(), value])
    }
    if (close) { if (TAGS.has(name) && !VOID.has(name)) out += '</' + name + '>'; continue }
    if (SKIP.has(name)) {
      if (selfClose) continue
      const end = html.toLowerCase().indexOf('</' + name, i)
      const gt = end < 0 ? -1 : html.indexOf('>', end)
      i = gt < 0 ? n : gt + 1
      continue
    }
    if (!TAGS.has(name)) continue
    let tag = '<' + name
    for (const [k, v] of attrs) {
      if (ATTRS.has(k)) tag += ' ' + k + '="' + escAttr(v) + '"'
      else if (k === 'src' && name === 'img' && IMG_SRC.test(v.trim())) tag += ' src="' + v.trim().replace(/\s/g, '') + '"'
    }
    out += tag + '>'
  }
  return out
}

/** Jupyter counts a cursor in code points; JavaScript strings count UTF-16 units. */
export const toCodePoints = (s: string, utf16: number) => [...s.slice(0, utf16)].length
export function fromCodePoints(s: string, points: number): number {
  let i = 0
  for (const ch of s) { if (points-- <= 0) break; i += ch.length }
  return i
}
