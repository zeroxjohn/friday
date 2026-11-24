import type { Editor, Tool, UIState } from '../canvas/editor'
import { MorphTooltip, type MorphTool } from '../components/MorphTooltip'
import { Icons } from './icons'
import { TOOLS } from './tools'

const MORPH_TOOLS: MorphTool[] = TOOLS.map((t) => ({ id: t.id, label: t.label, shortcut: t.key, icon: Icons[t.id] }))

export function Toolbar({ editor, ui }: { editor: Editor; ui: UIState }) {
  return (
    <div className="toolbar-wrap">
      <MorphTooltip tools={MORPH_TOOLS} value={ui.tool} onValueChange={(id) => editor.setTool(id as Tool)} side="bottom" aria-label="Canvas tools" />
    </div>
  )
}
