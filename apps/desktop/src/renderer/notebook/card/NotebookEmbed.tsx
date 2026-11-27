// The live notebook card in the embed layer (owner: card UI). Stub until rung 5.
import type { Editor } from '../../canvas/editor'
import type { NotebookElement } from '../../canvas/types'

export function NotebookEmbed({ el }: { el: NotebookElement; editor: Editor; rz: number; focused: boolean }) {
  return <div className="notebook-card" data-notebook={el.notebookId}>{el.title}</div>
}
