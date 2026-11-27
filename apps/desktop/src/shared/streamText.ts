// Stream output as a terminal shows it (pip, uv, tqdm, rich). Programs draw progress by moving the cursor: \r goes back to
// the line's start, \b one column, ESC[K erases to the line's end, ESC[nA moves up n lines. Appending the bytes as they
// come would stack every frame of a progress bar. This file plays the bytes onto a small screen of lines instead and
// writes the screen back as text: the characters that are still visible, with their SGR colours. JupyterLab does the
// same for \r and \b (removeOverwrittenChars); this also handles the erase and cursor-up escapes rich and uv use.
//
//   "10%\r50%\r100%\n"  ->  "100%\n"
//
// Main and the page both keep a running cell's stream text in this form, so a long tqdm loop stays one line in the
// .ipynb and on screen. appendStream reads only the lines the new chunk can reach, so a long log costs the chunk's size.
//
// The screen is STREAM_COLS wide and wraps as a terminal does, because uv's progress (indicatif) pads each bar to the
// terminal's width and lets the terminal wrap it before moving up over it. A wrapped row is marked, and the text joins
// it back to the row before, so a long line is still one line in the result.

/** The width the screen wraps at, and the width uv's pseudo-terminal gets (main/notebook/env.ts). */
export const STREAM_COLS = 100

/** One screen row: its characters, each one's SGR parameters, and whether it continues the row above (a wrap). */
interface Line { ch: string[]; st: string[]; wrap?: boolean }

const CSI = /^\x1b\[([0-9;?]*)([@-~])/
const OSC = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/
/** A text with only printable characters and newlines needs no screen. */
const SIMPLE = /^[^\x00-\x09\x0b-\x1f]*$/

class Screen {
  lines: Line[] = [{ ch: [], st: [] }]
  row = 0
  col = 0
  style = ''
  /** An escape cut off at the end of the input: kept raw until the next chunk completes it. */
  rest = ''

  write(text: string) {
    let i = 0
    const n = text.length
    while (i < n) {
      const c = text[i]
      if (c === '\x1b') {
        const s = text.slice(i, i + 64)
        const m = CSI.exec(s)
        if (m) { this.csi(m[1], m[2]); i += m[0].length; continue }
        const o = OSC.exec(s)
        if (o) { i += o[0].length; continue }
        // a CSI or OSC that the chunk cut off; or a two-byte escape (charset, keypad), which shows nothing
        if (/^\x1b(?:\[[0-9;?]*|\][^\x07\x1b]*|\x1b?)$/.test(s) && i + s.length === n) { this.rest = s; return }
        i += Math.min(2, n - i)
        continue
      }
      i++
      if (c === '\n') { this.down(1); this.col = 0 }
      else if (c === '\r') this.col = 0
      else if (c === '\b') this.col = Math.max(0, this.col - 1)
      else if (c === '\t') { const to = (Math.floor(this.col / 8) + 1) * 8; while (this.col < to) this.put(' ') }
      else if (c >= ' ' || c > '\x7f') this.put(c)
    }
  }

  private put(c: string) {
    // a terminal wraps when a character comes after the last column (not when the last column is written)
    if (this.col >= STREAM_COLS) {
      this.down(1)
      this.col = 0
      this.lines[this.row].wrap = true
    }
    const l = this.lines[this.row]
    while (l.ch.length < this.col) { l.ch.push(' '); l.st.push('') }
    l.ch[this.col] = c
    l.st[this.col] = this.style
    this.col++
  }

  private down(k: number) {
    this.row += k
    while (this.lines.length <= this.row) this.lines.push({ ch: [], st: [] })
  }

  private csi(params: string, f: string) {
    if (params.startsWith('?')) return
    const p = params.split(';').map((x) => (x === '' ? NaN : Number(x)))
    const n = Number.isNaN(p[0]) ? 1 : Math.max(1, p[0])
    const l = this.lines[this.row]
    switch (f) {
      case 'm': return this.sgr(params)
      case 'A': this.row = Math.max(0, this.row - n); return
      case 'B': return this.down(n)
      // up to the wrap point itself (a terminal stops one short), so a cursor kept between chunks can be put back exactly
      case 'C': this.col = Math.min(STREAM_COLS, this.col + n); return
      case 'D': this.col = Math.max(0, this.col - n); return
      case 'E': this.down(n); this.col = 0; return
      case 'F': this.row = Math.max(0, this.row - n); this.col = 0; return
      case 'G': this.col = Math.min(STREAM_COLS - 1, n - 1); return
      case 'K': {
        const k = Number.isNaN(p[0]) ? 0 : p[0]
        if (k === 0) { l.ch.length = Math.min(l.ch.length, this.col); l.st.length = l.ch.length }
        else if (k === 1) for (let j = 0; j <= this.col && j < l.ch.length; j++) { l.ch[j] = ' '; l.st[j] = '' }
        else { l.ch = []; l.st = [] }
        if (k === 2 || this.col === 0) l.wrap = false
        return
      }
      case 'J': {
        const k = Number.isNaN(p[0]) ? 0 : p[0]
        if (k === 0) { l.ch.length = Math.min(l.ch.length, this.col); l.st.length = l.ch.length; this.lines.length = this.row + 1 }
        else if (k >= 2) { this.lines = [{ ch: [], st: [] }]; this.row = 0; this.col = 0 }
        return
      }
    }
  }

  /** The SGR parameters in force, as one string: everything after the last reset. */
  private sgr(params: string) {
    const codes = params === '' ? ['0'] : params.split(';')
    let last = -1
    for (let j = 0; j < codes.length; j++) {
      const c = Number(codes[j] || 0)
      if (c === 0) last = j
      else if ((c === 38 || c === 48) && codes[j + 1] === '5') j += 2
      else if ((c === 38 || c === 48) && codes[j + 1] === '2') j += 4
    }
    const add = codes.slice(last + 1).join(';')
    this.style = last >= 0 ? add : [this.style, add].filter(Boolean).join(';')
    if (this.style.length > 96) this.style = this.style.slice(-96).replace(/^[^;]*;/, '')
  }

  /** The visible text, each line carrying its own colours (closed at its end), so any line boundary is a clean cut. */
  text(cursor: boolean): string {
    const out = this.lines.map((l) => {
      let s = '', cur = ''
      for (let j = 0; j < l.ch.length; j++) {
        if (l.st[j] !== cur) { s += '\x1b[' + (l.st[j] ? (cur ? '0;' : '') + l.st[j] : '0') + 'm'; cur = l.st[j] }
        s += l.ch[j]
      }
      return cur ? s + '\x1b[0m' : s
    // a wrapped row joins the row before only while that row still fills the width; an erase may have shortened it
    }).map((s, i) => (i && !(this.lines[i].wrap && this.lines[i - 1].ch.length >= STREAM_COLS) ? '\n' + s : s)).join('')
    if (!cursor) return out
    // where the next chunk writes: back up to the cursor's line and column, then its colours and any cut-off escape
    const last = this.lines.length - 1
    let tail = ''
    if (this.row < last) tail += '\x1b[' + (last - this.row) + 'A'
    if (this.row < last || this.col !== this.lines[last].ch.length) tail += '\r' + (this.col ? '\x1b[' + this.col + 'C' : '')
    if (this.style) tail += '\x1b[' + this.style + 'm'
    return out + tail + this.rest
  }
}

/**
 * The text a terminal would show for these bytes. cursor: also keep where the cursor is (as escapes at the end), so
 * more bytes can be appended later; without it the result is only what is visible (for display and for saving).
 */
export function termText(text: string, cursor = false): string {
  if (SIMPLE.test(text)) return text
  const s = new Screen()
  s.write(text)
  return s.text(cursor)
}

/** The lines the cursor can move up into: what the held text's tail and the chunk ask for, at most. */
function reach(prev: string, chunk: string): number {
  let up = 0
  const t = /\x1b\[(\d*)A(?:\r(?:\x1b\[\d+C)?)?(?:\x1b\[[0-9;]*m)?(?:\x1b[^\n]*)?$/.exec(prev)
  if (t) up += Number(t[1] || 1)
  // an escape the previous chunk cut off ends in this one, so read the two together and count what ends in this one
  const before = prev.slice(-24)
  for (const m of (before + chunk).matchAll(/\x1b\[(\d*)([AFHfJ])/g)) {
    if (m.index + m[0].length <= before.length) continue
    if ('HfJ'.includes(m[2])) return Infinity
    up += Number(m[1] || 1)
  }
  return up
}

/** A stream's held text (in termText's cursor form) with a new chunk played onto it. */
export function appendStream(prev: string, chunk: string): string {
  if (!chunk) return prev
  if (SIMPLE.test(chunk) && SIMPLE.test(prev.slice(prev.lastIndexOf('\n') + 1))) return prev + chunk
  const up = reach(prev, chunk)
  let start = prev.length
  for (let k = 0; k <= up && start > 0; k++) start = prev.lastIndexOf('\n', start - 1)
  start = up === Infinity || start < 0 ? 0 : start + 1
  return prev.slice(0, start) + termText(prev.slice(start) + chunk, true)
}
