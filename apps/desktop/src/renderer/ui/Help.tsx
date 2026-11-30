import { useEffect, useRef } from 'react'

const GROUPS: { title: string; rows: [string, string][] }[] = [
  { title: 'Tools', rows: [
    ['Hand (pan)', 'H'], ['Select', 'V or 1'], ['Rectangle', 'R or 2'], ['Diamond', 'D or 3'], ['Ellipse', 'O or 4'],
    ['Arrow', 'A or 5'], ['Line', 'L or 6'], ['Draw', 'P or 7'], ['Text', 'T or 8'], ['Eraser', 'E or 0'], ['Insert image', '9 or ⌘⇧I'], ['Notebook', 'N'], ['Keep tool on', 'Q'],
  ] },
  { title: 'View', rows: [
    ['Pan', 'Space + drag, or scroll'], ['Zoom', '⌘ + scroll, or pinch'], ['Zoom in / out', '⌘= / ⌘−'], ['Actual size', '⌘0'],
    ['Zoom to fit', '⇧1'], ['Zoom to selection', '⇧2'], ['Dark mode', '⌥⇧D'],
    ['Show / hide sidebar', '⌘B'], ['Show / hide minimap', '⇧M'], ['Show / hide properties', '⌥P'], ['Find a board', '⌘F'], ['Keyboard shortcuts', '⌘?'],
  ] },
  { title: 'Edit', rows: [
    ['Undo / Redo', '⌘Z / ⌘⇧Z'], ['Copy / Cut / Paste', '⌘C / ⌘X / ⌘V'], ['Duplicate', '⌘D, or ⌥ + drag'], ['Select all', '⌘A'],
    ['Delete', '⌫'], ['Group / Ungroup', '⌘G / ⌘⇧G'], ['Bring forward / to front', '⌘] / ⌘⇧]'], ['Send backward / to back', '⌘[ / ⌘⇧['],
    ['Flip', '⇧H / ⇧V'], ['Lock / unlock all', '⌘⇧L'], ['Copy / paste style', '⌘⌥C / ⌘⌥V'], ['Nudge', 'Arrows, ⇧ for 5px'],
    ['Edit text or line points', 'Enter, or double-click'], ['Write inside a shape', 'Enter, or double-click its centre'], ['Free text over a shape', '⌥ + double-click'], ['Keep ratio / from centre', 'hold ⇧ / ⌥'], ['Free an image\'s ratio', 'hold ⇧'],
  ] },
  { title: 'Agent', rows: [
    ['Ask about the selection, or edit the board', '⌘E'], ['Show / hide agents', '⌘J'], ['Accept the suggestion', 'Tab'], ['Send / new line', '↵ / ⇧↵'], ['Close the ask box', 'Esc'],
  ] },
  { title: 'File', rows: [['New board', '⌘N'], ['Import', '⌘O'], ['Save now / Export as .friday', '⌘S / ⌘⇧S']] },
]

export function Help({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-labelledby="help-title" tabIndex={-1}>
        <div className="dialog-head">
          <h2 id="help-title">Keyboard shortcuts</h2>
          <button className="chip-btn" aria-label="Close" onClick={onClose}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="help-grid">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3 className="mono-label"><span className="sq" />{g.title}</h3>
              <dl>
                {g.rows.map(([a, k]) => (
                  <div key={a} className="help-row"><dt>{a}</dt><dd><kbd>{k}</kbd></dd></div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
