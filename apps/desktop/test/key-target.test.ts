import { describe, expect, it } from 'vitest'
import { eventKeepsKeys, FOCUSED_EMBED, keepsKeys, type KeyTarget } from '../src/renderer/canvas/keyTarget'

/** A DOM-less element: its tag, whether it is contenteditable, and whether a focused embed's wrapper holds it. */
const node = (tagName: string, { editable = false, inFocusedEmbed = false } = {}): KeyTarget => ({
  tagName,
  isContentEditable: editable,
  closest: (selector: string) => (selector === FOCUSED_EMBED && inFocusedEmbed ? { tagName: 'DIV' } : null),
})

describe('keepsKeys', () => {
  it('gives the board keys aimed at nothing, the page or the board itself', () => {
    expect(keepsKeys(null)).toBe(false)
    expect(keepsKeys(undefined)).toBe(false)
    expect(keepsKeys({} as KeyTarget)).toBe(false)
    expect(keepsKeys(node('BODY'))).toBe(false)
    expect(keepsKeys(node('CANVAS'))).toBe(false)
  })

  it('keeps keys in fields: inputs, textareas and contenteditable text', () => {
    expect(keepsKeys(node('INPUT'))).toBe(true)
    expect(keepsKeys(node('TEXTAREA'))).toBe(true)
    expect(keepsKeys(node('DIV', { editable: true }))).toBe(true)
  })

  it('keeps keys in a focused notebook, in edit mode and in command mode', () => {
    // edit mode: a cell's CodeMirror content
    expect(keepsKeys(node('DIV', { editable: true, inFocusedEmbed: true }))).toBe(true)
    // command mode: the card root (.nb-card, tabIndex -1) has focus, and nothing in it is editable
    expect(keepsKeys(node('DIV', { inFocusedEmbed: true }))).toBe(true)
    // a cell's outputs, its toolbar buttons, the find field
    expect(keepsKeys(node('PRE', { inFocusedEmbed: true }))).toBe(true)
    expect(keepsKeys(node('BUTTON', { inFocusedEmbed: true }))).toBe(true)
    expect(keepsKeys(node('INPUT', { inFocusedEmbed: true }))).toBe(true)
  })

  it('keeps keys in a focused web page', () => {
    expect(keepsKeys(node('WEBVIEW', { inFocusedEmbed: true }))).toBe(true)
  })

  it('gives the board keys again once the embed is not focused (Esc or a press outside)', () => {
    expect(keepsKeys(node('DIV'))).toBe(false)
    expect(keepsKeys(node('BUTTON'))).toBe(false)
  })

  it('asks for the focused-embed wrapper the embed layer marks', () => {
    const asked: string[] = []
    keepsKeys({ tagName: 'DIV', isContentEditable: false, closest: (s: string) => (asked.push(s), null) })
    expect(asked).toEqual(['.embed[data-focused]'])
  })
})

describe('eventKeepsKeys', () => {
  // CodeMirror deletes the text a ⌘X or a Backspace was aimed at before the board's listener runs: the event's target is
  // then a detached span, neither editable nor inside an embed
  const detached: KeyTarget = { tagName: 'SPAN', isContentEditable: false, closest: () => null }

  it('keeps the keys when the target was taken out of a cell that still has focus', () => {
    expect(eventKeepsKeys({ target: detached as EventTarget }, node('DIV', { editable: true, inFocusedEmbed: true }))).toBe(true)
  })

  it('keeps the keys when the target was taken out of a command-mode card that still has focus', () => {
    expect(eventKeepsKeys({ target: detached as EventTarget }, node('DIV', { inFocusedEmbed: true }))).toBe(true)
  })

  it('keeps the keys when the target itself is a field, whatever has focus', () => {
    expect(eventKeepsKeys({ target: node('TEXTAREA') as EventTarget }, node('BODY'))).toBe(true)
  })

  it('gives the board keys when neither the target nor the focused element is the person\'s', () => {
    expect(eventKeepsKeys({ target: node('BODY') as EventTarget }, node('BODY'))).toBe(false)
    expect(eventKeepsKeys({ target: node('CANVAS') as EventTarget }, null)).toBe(false)
  })
})
