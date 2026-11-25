// What an agent writes, by John's rules (2026-11-25): a card reply that leads with a headline, and on the board the normal font for its text,
// monospace for code (formatted first), and the hand font left on what the person wrote.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../src/main/boards/store'
import { BoardTools } from '../src/main/coordinator/boardTools'
import { FULL_ANSWER, HEADLINE_WORDS, fitCardReply, splitHeadline } from '../src/main/coordinator/cardReply'
import { codeOf, formatCode } from '../src/main/coordinator/codeText'
import { normalizeElement } from '../src/main/coordinator/elements'
import { CoordinatorStore } from '../src/main/coordinator/store'

const words = (n: number, w = 'word') => Array.from({ length: n }, (_, i) => w + i).join(' ')
const flat = (s: string) => s.replace(FULL_ANSWER, '').split(/\s+/).filter(Boolean).join(' ')

describe('the card headline (FRID-60)', () => {
  it('takes a short first line as the headline and stores the rest under Full answer', () => {
    const reply = 'Yes: "Board gate" is three things in three files.\n\n- Revision check\n- Board scope'
    expect(splitHeadline(reply)).toEqual({ headline: 'Yes: "Board gate" is three things in three files.', rest: '- Revision check\n- Board scope' })
    expect(fitCardReply(reply)).toBe(`Yes: "Board gate" is three things in three files.\n\n${FULL_ANSWER}\n- Revision check\n- Board scope`)
  })

  it('stores a headline-only reply as it is', () => {
    expect(fitCardReply('Yes, three tries.')).toBe('Yes, three tries.')
    expect(splitHeadline('Yes, three tries.')).toEqual({ headline: 'Yes, three tries.', rest: '' })
  })

  it("takes a heading's, a bullet's or bold's marks off the headline", () => {
    expect(splitHeadline('## Three tries, then dropped\nmore').headline).toBe('Three tries, then dropped')
    expect(splitHeadline('- Three tries, then dropped\n- more').headline).toBe('Three tries, then dropped')
    expect(splitHeadline('**Three tries, then dropped**\nmore').headline).toBe('Three tries, then dropped')
  })

  it('falls back to the first sentence of a long first line, else its first words, and keeps every word', () => {
    const para = 'First sentence is short. ' + words(80) + '.'
    expect(splitHeadline(para).headline).toBe('First sentence is short.')
    expect(flat(fitCardReply(para))).toBe(flat(para))
    const run = words(100)
    expect(splitHeadline(run).headline.split(' ')).toHaveLength(HEADLINE_WORDS)
    expect(flat(fitCardReply(run))).toBe(flat(run))
  })

  it('a reply that opens with code has no headline and is stored whole', () => {
    const reply = '```ts\nconst a = 1\n```\nThat is all.'
    expect(splitHeadline(reply)).toEqual({ headline: '', rest: reply })
    expect(fitCardReply(reply)).toBe(reply)
  })

  it('reads a reply stored before FRID-60 (a short answer of several lines, then Full answer)', () => {
    const old = `Yes. It reads maxAttempts.\n- one\n- two\n\n${FULL_ANSWER}\n- three`
    expect(splitHeadline(old)).toEqual({ headline: 'Yes. It reads maxAttempts.', rest: '- one\n- two\n\n- three' })
    expect(splitHeadline(fitCardReply(old))).toEqual(splitHeadline(old))
  })
})

describe('fonts on what an agent writes', () => {
  it('a new text, a label and a note default to the normal font', () => {
    expect(normalizeElement({ type: 'text', text: 'Revision check' }, null).fontFamily).toBe('normal')
    expect(normalizeElement({ type: 'text', text: 'Scope', containerId: 'box' }, null).fontFamily).toBe('normal')
  })

  it('keeps the hand font on text the person drew when the agent edits it', () => {
    const mine = { id: 't', type: 'text', text: 'Board gate', fontFamily: 'hand', fontSize: 20 }
    expect(normalizeElement({ id: 't', text: 'Board gate v2' }, mine).fontFamily).toBe('hand')
  })

  it('code is monospace: by flag, by language, by fence, by fontFamily', () => {
    expect(normalizeElement({ type: 'text', text: 'x()', code: true }, null).fontFamily).toBe('code')
    expect(normalizeElement({ type: 'text', text: 'x()', code: 'ts' }, null).fontFamily).toBe('code')
    const fenced = normalizeElement({ type: 'text', text: '```ts\nconst a = 1\n```' }, null)
    expect(fenced).toMatchObject({ fontFamily: 'code', text: 'const a = 1' })
    expect(normalizeElement({ type: 'text', text: 'x()', fontFamily: 'code' }, null).fontFamily).toBe('code')
  })

  it('codeOf reads the language from the flag or the fence, and ignores plain text', () => {
    expect(codeOf({ text: '```JSON\n{}\n```' })).toEqual({ code: '{}', lang: 'json' })
    expect(codeOf({ text: 'a', code: 'CSS' })).toEqual({ code: 'a', lang: 'css' })
    expect(codeOf({ text: 'mcp/server.ts · loopback' })).toBeNull()
  })
})

describe('formatting code before it lands', () => {
  it('formats TS, JS, JSON and CSS with Prettier', async () => {
    expect(await formatCode('const   a={b:1,c:[1,2]};', 'ts')).toBe('const a = { b: 1, c: [1, 2] }')
    expect(await formatCode('function f(x){return x*2}', 'js')).toBe('function f(x) {\n  return x * 2\n}')
    expect(await formatCode('{"a":1,"b":[true,null]}', 'json')).toBe('{ "a": 1, "b": [true, null] }')
    expect(await formatCode('a{color:red;margin:0}', 'css')).toBe('a {\n  color: red;\n  margin: 0;\n}')
  })

  it('falls back to the raw text when it does not parse, or for another language', async () => {
    expect(await formatCode('const = = ;', 'ts')).toBe('const = = ;')
    expect(await formatCode('SELECT  *  FROM t', 'sql')).toBe('SELECT  *  FROM t')
    expect(await formatCode('x  =  1\n', null)).toBe('x  =  1')
  })
})

describe('board_apply_patch stores the fonts and the formatted code', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

  it('writes normal text, formatted monospace code, and leaves the person\'s hand text alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-output-'))
    dirs.push(dir)
    const boards = new BoardStore(join(dir, 'friday.db'))
    const coord = new CoordinatorStore(() => boards.db)
    const board = boards.create({ title: 'Output' })
    boards.patch({ id: board.id, baseRev: 0, put: [{ id: 'mine', z: 'a0', el: { id: 'mine', type: 'text', text: 'Board gate', fontFamily: 'hand', fontSize: 20, x: 0, y: 0, width: 100, height: 25 } }], del: [], actor: 'person' } as never)
    const tools = new BoardTools({ boards: () => boards, coord: () => coord, scene: () => {} })
    const out = await tools.run('board_apply_patch', {
      baseRev: boards.open(board.id).rev,
      put: [
        { id: 'label', type: 'text', x: 200, y: 0, text: 'Revision check' },
        { id: 'snippet', type: 'text', x: 200, y: 80, text: '```ts\nif(el.version>base){conflicts.push(id)}\n```' },
        { id: 'mine', text: 'Board gate (3 parts)' },
      ],
    }, { boardId: board.id, runId: null, toolCallId: null, messageId: null })
    expect(out.isError).toBe(false)
    const els = Object.fromEntries((JSON.parse(boards.open(board.id).elements) as Record<string, unknown>[]).map((e) => [e.id as string, e]))
    expect(els.label.fontFamily).toBe('normal')
    expect(els.snippet).toMatchObject({ fontFamily: 'code', text: 'if (el.version > base) {\n  conflicts.push(id)\n}' })
    expect(els.snippet.code).toBeUndefined()
    expect(els.mine).toMatchObject({ fontFamily: 'hand', text: 'Board gate (3 parts)' })
  })
})
