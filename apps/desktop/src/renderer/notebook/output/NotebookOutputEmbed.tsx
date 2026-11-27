// A notebook cell's outputs dragged onto the board (owner: drag-out). Stub until rung 9.
import type { Editor } from '../../canvas/editor'
import type { NotebookOutputElement } from '../../canvas/types'

export function NotebookOutputEmbed({ el }: { el: NotebookOutputElement; editor: Editor; rz: number }) {
  return <div className="notebook-output" data-cell={el.cellId} />
}
