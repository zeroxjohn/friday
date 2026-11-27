// The canvas tools along the top. A click picks a tool; the Notebook button places a notebook at the view's centre at once
// (N, then a click, places it where the click lands).
import type { Editor, Tool, UIState } from '../canvas/editor'
import { MorphTooltip, type MorphTool } from '../components/MorphTooltip'
import { Icons } from './icons'
import { TOOLS } from './tools'

const MORPH_TOOLS: MorphTool[] = TOOLS.map((t) => ({ id: t.id, label: t.label, shortcut: t.key, icon: Icons[t.id] }))

export function Toolbar({ editor, ui }: { editor: Editor; ui: UIState }) {
  return (
    <div className="toolbar-wrap">
      <MorphTooltip tools={MORPH_TOOLS} value={ui.tool} onValueChange={(id) => (id === 'notebook' ? void editor.placeNotebook() : editor.setTool(id as Tool))} side="bottom" aria-label="Canvas tools" />
    </div>
  )
}
