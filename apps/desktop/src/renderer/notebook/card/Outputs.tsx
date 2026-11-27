// A cell's outputs (rung 5: text and streams). Each block carries the drag handle the drag-out feature (renderer/notebook/output)
// looks for; this file only places it.
import { memo } from 'react'
import type { NbOutput } from '../../../shared/notebook'
import { outputView } from './outputView'

export const Outputs = memo(function Outputs({ cellId, outputs }: {
  cellId: string
  outputs: readonly NbOutput[]
  install: { pkg: string; busy: boolean; error: string | null } | null
  onInstall: (pkg: string) => void
}) {
  if (!outputs.length) return null
  return (
    <div className="nb-outputs">
      <i className="nb-out-grip" data-drag-output={cellId} />
      {outputs.map((o, i) => {
        const v = outputView(o)
        if (v.kind !== 'text') return null
        return <pre key={i} className="nb-out-text" data-stderr={v.stderr || undefined}>{v.text}</pre>
      })}
    </div>
  )
})
