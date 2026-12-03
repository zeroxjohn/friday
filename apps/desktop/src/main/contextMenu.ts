import type { MenuItemConstructorOptions } from 'electron'

/** The part of webContents' context-menu params the menu reads. */
export interface EditParams {
  isEditable: boolean
  misspelledWord: string
  dictionarySuggestions: string[]
  selectionText: string
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean }
}

export interface EditActions {
  replace: (word: string) => void
  addToDictionary: (word: string) => void
  lookUp: (() => void) | null
}

/** The native right-click menu of a text field or a text selection: spelling suggestions first, then the macOS items. */
export function editMenu(p: EditParams, a: EditActions, mac: boolean): MenuItemConstructorOptions[] {
  const hasText = p.selectionText.trim().length > 0
  if (!p.isEditable && !hasText) return []
  const items: MenuItemConstructorOptions[] = []
  if (p.isEditable && p.misspelledWord) {
    if (p.dictionarySuggestions.length === 0) items.push({ label: 'No Guesses Found', enabled: false })
    for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => a.replace(s) })
    items.push({ type: 'separator' }, { label: 'Learn Spelling', click: () => a.addToDictionary(p.misspelledWord) }, { type: 'separator' })
  }
  if (mac && hasText && a.lookUp) {
    const word = p.selectionText.trim()
    items.push({ label: `Look Up “${word.length > 24 ? word.slice(0, 24) + '…' : word}”`, click: a.lookUp }, { type: 'separator' })
  }
  if (p.isEditable) items.push({ role: 'cut', enabled: p.editFlags.canCut })
  items.push({ role: 'copy', enabled: p.editFlags.canCopy })
  if (p.isEditable) items.push({ role: 'paste', enabled: p.editFlags.canPaste }, { role: 'selectAll', enabled: p.editFlags.canSelectAll })
  if (mac && p.isEditable) {
    items.push(
      { type: 'separator' },
      { label: 'Substitutions', submenu: [{ role: 'showSubstitutions' }, { type: 'separator' }, { role: 'toggleSmartQuotes' }, { role: 'toggleSmartDashes' }, { role: 'toggleTextReplacement' }] },
      { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
    )
  }
  return items
}
