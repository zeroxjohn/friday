// An agent's change to a cell's code, shown in place of the code until the person keeps it or undoes it: removed lines
// struck through in the danger colour, added lines in the success colour, with a line or two around them.
import { memo, useMemo } from 'react'
import { lineDiff } from './diff'

export const ChangeView = memo(function ChangeView({ before, after, onKeep, onUndo }: { before: string; after: string; onKeep: () => void; onUndo: () => void }) {
  const rows = useMemo(() => lineDiff(before, after), [before, after])
  const added = rows.filter((r) => r.kind === 'add').length, removed = rows.filter((r) => r.kind === 'del').length
  return (
    <div className="nb-change" role="group" aria-label={'friday changed this cell: ' + added + ' lines added, ' + removed + ' removed'}>
      <div className="nb-change-head">
        <span className="nb-change-title">Changed by friday <span className="nb-change-count"><b data-kind="add">+{added}</b> <b data-kind="del">−{removed}</b></span></span>
        <button type="button" className="nb-change-btn" onClick={onUndo}>Undo</button>
        <button type="button" className="nb-change-btn" data-primary="" onClick={onKeep}>Keep</button>
      </div>
      <pre className="nb-change-code">
        {rows.map((r, i) => r.kind === 'skip'
          ? <span key={i} className="nb-change-line" data-kind="skip">{'⋯ ' + r.count + (r.count === 1 ? ' unchanged line' : ' unchanged lines')}{'\n'}</span>
          : <span key={i} className="nb-change-line" data-kind={r.kind}>{r.text || '\u200b'}{'\n'}</span>)}
      </pre>
    </div>
  )
})
