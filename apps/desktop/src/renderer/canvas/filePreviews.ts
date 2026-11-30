// Pages that come after a file card lands (docs/files.md: Conversion). A card can be on the board before its pages are
// made: LibreOffice is converting it, an agent or another Mac added it, or LibreOffice was installed since. The first
// draw of such a card asks the main process once per file per session; the answer goes to every card of that file
// (Editor.applyFilePreview). While LibreOffice works, the card says "Converting…".
import type { DocPreview, FridayDesktop } from '../../bridge/types'
import { converts } from '../../shared/docs'
import type { FileElement } from './types'

const asked = new Set<string>()
const pending = new Set<string>()
let api: FridayDesktop['files'] | null = null
let apply: ((fileId: string, preview: DocPreview | null) => void) | null = null
let converter = false

/** Set by the app: where to ask, and what to do with an answer (null: the ask failed; the card only redraws). */
export function connectPreviews(files: FridayDesktop['files'], onPreview: (fileId: string, preview: DocPreview | null) => void) {
  api = files
  apply = onPreview
  void files.converter().then((c) => { converter = c }, () => {})
}

/** True when LibreOffice is on this Mac, as the main process found it at launch. */
export const hasConverter = () => converter

/** True while LibreOffice is making this file's PDF. */
export const converting = (fileId: string) => converter && pending.has(fileId)

/** From the card's draw: ask once for an Office card whose pages are not a PDF's yet. Cheap after the first call. */
export function watchPreview(el: Pick<FileElement, 'fileId' | 'kind' | 'via'>) {
  if (!api || asked.has(el.fileId) || !converts(el.kind) || el.via === 'converted') return
  const id = el.fileId
  asked.add(id)
  pending.add(id)
  api.preview(id).then((p) => { pending.delete(id); apply?.(id, p) }, () => { pending.delete(id); apply?.(id, null) })
}
