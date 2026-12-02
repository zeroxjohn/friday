import { describe, expect, it } from 'vitest'
import { editMenu, type EditParams } from '../src/main/contextMenu'

const flags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
const field = (o: Partial<EditParams> = {}): EditParams => ({ isEditable: true, misspelledWord: '', dictionarySuggestions: [], selectionText: '', editFlags: flags, ...o })
const acts = () => {
  const log: string[] = []
  return { log, a: { replace: (w: string) => log.push('replace:' + w), addToDictionary: (w: string) => log.push('learn:' + w), lookUp: () => log.push('lookup') } }
}
const labels = (m: ReturnType<typeof editMenu>) => m.map((i) => i.label ?? i.role ?? i.type)

describe('editMenu', () => {
  it('offers suggestions and Learn Spelling for a misspelled word', () => {
    const { log, a } = acts()
    const m = editMenu(field({ misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten', 'tea'], selectionText: 'teh' }), a, true)
    expect(labels(m).slice(0, 5)).toEqual(['the', 'ten', 'tea', 'separator', 'Learn Spelling'])
    ;(m[0].click as () => void)()
    ;(m[4].click as () => void)()
    expect(log).toEqual(['replace:the', 'learn:teh'])
    expect(labels(m)).toContain('Look Up “teh”')
    expect(labels(m)).toContain('Substitutions')
  })
  it('says No Guesses Found when the dictionary has none', () => {
    const m = editMenu(field({ misspelledWord: 'qzxv' }), acts().a, true)
    expect(m[0]).toMatchObject({ label: 'No Guesses Found', enabled: false })
  })
  it('caps suggestions at 5', () => {
    const m = editMenu(field({ misspelledWord: 'x', dictionarySuggestions: ['a', 'b', 'c', 'd', 'e', 'f'] }), acts().a, false)
    expect(m.filter((i) => i.click && i.label?.length === 1)).toHaveLength(5)
  })
  it('shows only edit items in a correctly spelled field, without mac items elsewhere', () => {
    expect(labels(editMenu(field(), acts().a, false))).toEqual(['cut', 'copy', 'paste', 'selectAll'])
  })
  it('shows Copy and Look Up for selected text outside a field, and nothing for a plain click', () => {
    const p = { ...field({ selectionText: 'board' }), isEditable: false }
    expect(labels(editMenu(p, acts().a, true))).toEqual(['Look Up “board”', 'separator', 'copy'])
    expect(editMenu({ ...field(), isEditable: false }, acts().a, true)).toEqual([])
  })
})
