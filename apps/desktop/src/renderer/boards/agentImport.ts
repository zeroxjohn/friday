// board_add_files (main/coordinator/boardTools.ts): an agent's file goes through the import a drop uses, readAnyFile, so
// it is typed, refused, stored, converted and previewed the same way. Main checks the path, reads the bytes and stages
// them under a one-time token, then calls window.__fridayImportFile through webContents.executeJavaScript, as
// board_snapshot does. The page answers the fields of the element that shows the file; main places it and puts every
// file of the call in one patch.
import { ImageError, importedCard, readAnyFile } from '../canvas/imageImport'
import { seedImage } from '../canvas/images'

export interface StagedFile { token: string; name: string; size: number }

export async function importStaged(f: StagedFile): Promise<{ card: Record<string, unknown> } | { error: string }> {
  const desktop = window.fridayDesktop
  if (!desktop) return { error: 'needs the friday desktop app' }
  try {
    const r = await readAnyFile({ name: f.name, size: f.size, read: () => desktop.files.staged(f.token) }, desktop.files)
    if (!('doc' in r) && r.img) seedImage(r.meta.id, r.img)
    return { card: { ...importedCard(r), name: r.name, ...('doc' in r ? {} : { scale: [1, 1] }) } }
  } catch (err) {
    return { error: err instanceof ImageError ? err.message : 'could not be read in' }
  }
}

declare global {
  interface Window {
    __fridayImportFile?: (f: StagedFile) => ReturnType<typeof importStaged>
    /** Set by App: the open board and the centre of its view, in board units. */
    __fridayView?: () => { boardId: string; center: [number, number] } | null
  }
}

window.__fridayImportFile = importStaged
