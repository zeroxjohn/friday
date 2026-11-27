import { describe, expect, it } from 'vitest'
import { commandKey, elapsed, findMatches, headingSource, mergeSources, selectedIds, splitSource, type KeyLike } from '../src/renderer/notebook/card/commands'

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({ key: k, code: '', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods })
const cmd = (k: string, mods: Partial<KeyLike> = {}, chord: string | null = null, mac = true) => commandKey(key(k, mods), chord, mac).command

describe('command mode keys (JupyterLab 4 defaults)', () => {
  it('runs with Shift, the accelerator or Alt plus Enter, and Enter edits', () => {
    expect(cmd('Enter', { shiftKey: true })).toBe('runNext')
    expect(cmd('Enter', { metaKey: true })).toBe('run')
    expect(cmd('Enter', { ctrlKey: true }, null, false)).toBe('run')
    expect(cmd('Enter', { altKey: true })).toBe('runInsert')
    expect(cmd('Enter')).toBe('edit')
    expect(cmd('Escape')).toBe('leave')
  })
  it('maps the single keys', () => {
    expect([cmd('a'), cmd('b'), cmd('z'), cmd('m'), cmd('y'), cmd('c'), cmd('x'), cmd('v'), cmd('l'), cmd('o')])
      .toEqual(['insertAbove', 'insertBelow', 'undo', 'toMarkdown', 'toCode', 'copy', 'cut', 'paste', 'lineNumbers', 'toggleOutput'])
    expect([cmd('j'), cmd('k'), cmd('ArrowDown'), cmd('ArrowUp')]).toEqual(['down', 'up', 'down', 'up'])
    expect(cmd('3')).toBe('heading3')
  })
  it('maps Shift and Ctrl+Shift keys, upper-case letters included', () => {
    expect([cmd('J', { shiftKey: true }), cmd('K', { shiftKey: true }), cmd('ArrowDown', { shiftKey: true }), cmd('End', { shiftKey: true })])
      .toEqual(['extendDown', 'extendUp', 'extendDown', 'extendBottom'])
    expect([cmd('M', { shiftKey: true }), cmd('V', { shiftKey: true }), cmd('L', { shiftKey: true })]).toEqual(['merge', 'pasteAbove', 'lineNumbers'])
    expect([cmd('ArrowUp', { ctrlKey: true, shiftKey: true }), cmd('ArrowDown', { ctrlKey: true, shiftKey: true }), cmd('M', { ctrlKey: true, shiftKey: true })])
      .toEqual(['moveUp', 'moveDown', 'mergeBelow'])
    expect(cmd('Backspace', { ctrlKey: true })).toBe('mergeAbove')
    expect([cmd('a', { metaKey: true }), cmd('f', { metaKey: true })]).toEqual(['selectAll', 'find'])
  })
  it('needs both keys of D D, I I and 0 0, and a different key breaks the chord', () => {
    expect(commandKey(key('d'), null, true)).toEqual({ command: null, chord: 'd' })
    expect(commandKey(key('d'), 'd', true)).toEqual({ command: 'delete', chord: null })
    expect(commandKey(key('i'), 'i', true).command).toBe('interrupt')
    expect(commandKey(key('0'), '0', true).command).toBe('restart')
    expect(commandKey(key('i'), 'd', true)).toEqual({ command: null, chord: 'i' })
    expect(commandKey(key('b'), 'd', true).command).toBe('insertBelow')
  })
  it('leaves other modified keys alone, so they never act on cells', () => {
    expect(cmd('c', { metaKey: true })).toBeNull()
    expect(cmd('d', { altKey: true })).toBeNull()
    expect(cmd('q')).toBeNull()
  })
})

describe('cell list steps', () => {
  const ids = ['a', 'b', 'c', 'd']
  it('selects from the anchor to the active cell in either direction', () => {
    expect(selectedIds(ids, null, 'b')).toEqual(['b'])
    expect(selectedIds(ids, 'b', 'd')).toEqual(['b', 'c', 'd'])
    expect(selectedIds(ids, 'c', 'a')).toEqual(['a', 'b', 'c'])
    expect(selectedIds(ids, 'gone', 'c')).toEqual(['c'])
    expect(selectedIds(ids, 'a', null)).toEqual([])
  })
  it('merges with a blank line, as JupyterLab', () => {
    expect(mergeSources(['x = 1', 'y = 2'])).toBe('x = 1\n\ny = 2')
  })
  it('splits at the cursor and drops the newlines at the cut', () => {
    expect(splitSource('a = 1\nb = 2', [6])).toEqual(['a = 1', 'b = 2'])
    expect(splitSource('abc', [1, 2])).toEqual(['a', 'b', 'c'])
    expect(splitSource('abc', [0])).toEqual(['', 'abc'])
  })
  it('makes headings and replaces an old heading level', () => {
    expect(headingSource('Title', 2)).toBe('## Title')
    expect(headingSource('### Title', 1)).toBe('# Title')
  })
  it('formats run times', () => {
    expect([elapsed(12.4), elapsed(3400), elapsed(65_000)]).toEqual(['12ms', '3.4s', '1m 05s'])
  })
  it('finds every case-insensitive match', () => {
    expect(findMatches('Plot plot PLOT', 'plot')).toEqual([[0, 4], [5, 9], [10, 14]])
    expect(findMatches('abc', '')).toEqual([])
  })
})
