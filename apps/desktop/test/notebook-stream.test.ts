import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendStream, termText } from '../src/shared/streamText'

const E = '\x1b'
/** Plays chunks one at a time, as a running cell's stream messages arrive, and returns what shows. */
const play = (...chunks: string[]) => termText(chunks.reduce(appendStream, ''))

describe('termText', () => {
  it('keeps what a progress bar wrote last on a line', () => {
    expect(termText('10%\r50%\r100%\nnext\r\nend')).toBe('100%\nnext\nend')
  })
  it('overwrites only the columns a shorter frame writes, as a terminal does', () => {
    expect(termText('abcdef\rXY')).toBe('XYcdef')
    expect(termText('abc\b\bZ')).toBe('aZc')
  })
  it('erases to the line end on ESC[K and the whole line on ESC[2K', () => {
    expect(termText('downloading 10MB\r' + E + '[Kdone')).toBe('done')
    expect(termText('old line' + E + '[2K\rnew')).toBe('new')
  })
  it('redraws lines above after ESC[nA, as rich and uv progress bars do', () => {
    const frame = (a: number, b: number) => 'a ' + a + '%\nb ' + b + '%\n'
    expect(termText(frame(1, 2) + E + '[2A' + frame(50, 60) + E + '[2A' + frame(100, 100))).toBe('a 100%\nb 100%\n')
  })
  it('keeps SGR colours, closed at each line end, and drops cursor-visibility and title escapes', () => {
    expect(termText(E + '[?25l' + E + '[31mred\nstill red' + E + '[0m ok' + E + ']0;title\x07')).toBe(E + '[31mred' + E + '[0m\n' + E + '[31mstill red' + E + '[0m ok')
  })
  it('does not read a 256-colour index of 0 as a reset', () => {
    expect(termText(E + '[1;38;5;0mx\ry')).toBe(E + '[1;38;5;0my' + E + '[0m')
  })
  it('leaves text without control characters as it is', () => {
    const t = 'plain ' + E + '[32mgreen' + E + '[0m\n'
    expect(termText(t)).toBe(t)
  })
})

describe('uv in a pseudo-terminal', () => {
  // uv pip install --reinstall --no-cache six tqdm, as its 100-column pty wrote it: spinners, then download bars that rely on the
  // terminal wrapping each 100-column row before ESC[nA moves back over them
  const raw = readFileSync(join(import.meta.dirname, 'fixtures/uv-pty-download.txt'), 'utf8')
  it('shows its result lines and none of its frames, however the bytes are cut', () => {
    const want = ['Using Python 3.14.9 environment at: /tmp/env', 'Resolved 2 packages in 280ms', 'Prepared 2 packages in 59ms', 'Uninstalled 1 package in 1ms', 'Installed 2 packages in 3ms', ' ~ six==1.17.0', ' + tqdm==4.70.1', '']
    for (const step of [raw.length, 1, 13, 64]) {
      let held = ''
      for (let i = 0; i < raw.length; i += step) held = appendStream(held, raw.slice(i, i + step))
      const lines = termText(held).replace(/\x1b\[[0-9;]*m/g, '').split('\n')
      expect(lines.map((l) => l.trimEnd())).toEqual(want)
    }
  })
  it('keeps a long line whole: a wrapped row joins the row before', () => {
    const long = 'x'.repeat(250)
    expect(termText(long + '\r\n' + E + '[1mok' + E + '[0m')).toBe(long + '\n' + E + '[1mok' + E + '[0m')
  })
})

describe('appendStream', () => {
  it('shows a tqdm loop as one updating line, whatever the chunking', () => {
    const frames = Array.from({ length: 50 }, (_, i) => '\r' + i * 2 + '%|' + '#'.repeat(i) + '| ' + i + '/49')
    const held = frames.reduce(appendStream, '')
    expect(termText(held)).toBe(frames.at(-1)!.slice(1))
    expect(held.length).toBeLessThan(frames.at(-1)!.length + 8)
    // the same bytes cut at arbitrary points, escapes included
    const all = 'Collecting six\n' + E + '[2K' + frames.join('') + '\n' + E + '[32mdone' + E + '[0m\n'
    const cuts = [] as string[]
    for (let i = 0; i < all.length; i += 7) cuts.push(all.slice(i, i + 7))
    expect(play(...cuts)).toBe(termText(all))
    expect(termText(all)).toBe('Collecting six\n' + frames.at(-1)!.slice(1) + '\n' + E + '[32mdone' + E + '[0m\n')
  })
  it('lets a later chunk move up into lines an earlier chunk wrote', () => {
    expect(play('a 1%\nb 1%\n', E + '[2A', 'a 99%\nb 99%\n')).toBe('a 99%\nb 99%\n')
  })
  it('appends plain text without replaying the lines before it', () => {
    let held = ''
    for (let i = 0; i < 2000; i++) held = appendStream(held, 'line ' + i + '\n')
    expect(held.split('\n').length).toBe(2001)
    expect(appendStream('a\nb', 'c')).toBe('a\nbc')
  })
  it('keeps the colour in force across chunks', () => {
    expect(play(E + '[33mwarn', 'ing\n')).toBe(E + '[33mwarning' + E + '[0m\n')
  })
})
