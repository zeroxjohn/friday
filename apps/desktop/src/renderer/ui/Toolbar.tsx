import type { Editor, Tool, UIState } from '../canvas/editor'
import { MorphTooltip, type MorphTool } from '../components/MorphTooltip'
import { Icons } from './icons'
import { TOOLS } from './tools'

const MORPH_TOOLS: MorphTool[] = TOOLS.map((t) => ({ id: t.id, label: t.label, shortcut: t.key, icon: Icons[t.id] }))

export function Toolbar({ editor, ui }: { editor: Editor; ui: UIState }) {
  return (
    <div className="toolbar-wrap">
      <button
        className="chip-btn lock-btn"
        aria-pressed={ui.locked}
        aria-label={ui.locked ? 'Keep tool selected after drawing: on (Q)' : 'Keep tool selected after drawing: off (Q)'}
        title={ui.locked ? 'Tool stays on after drawing  Q' : 'Keep tool on after drawing  Q'}
        onClick={() => editor.setLocked(!ui.locked)}
      >
        {ui.locked ? Icons.lock : Icons.unlock}
      </button>
      <MorphTooltip tools={MORPH_TOOLS} value={ui.tool} onValueChange={(id) => editor.setTool(id as Tool)} side="bottom" aria-label="Canvas tools" />
    </div>
  )
}
