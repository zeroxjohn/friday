import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import changelog from '../../../../../../CHANGELOG.md?raw'
import { parseChangelog, releaseDate, type ChangeItem } from './changelog'
import { markSeen } from './seen'
import '../../styles/whatsnew.css'

const RELEASES = parseChangelog(changelog)

/** Backtick spans in an entry are code. */
function inline(text: string): ReactNode[] {
  return text.split(/`([^`]+)`/).map((s, i) => (i % 2 ? <code key={i}>{s}</code> : s))
}

function Item({ item }: { item: ChangeItem }) {
  return (
    <li>
      {inline(item.text)}
      {item.refs.length > 0 && <span className="wn-refs">{item.refs.map((n) => '#' + n).join(' ')}</span>}
    </li>
  )
}

/** Settings → What's new: every release, newest first. The date and version sit left, what changed sits right, grouped by Added, Changed and Fixed. */
export function WhatsNewPage() {
  useEffect(markSeen, [])
  return (
    <ol className="wn-log" aria-label="Releases">
      {RELEASES.map((r, i) => (
        <li key={r.version} className="wn-rel" data-latest={i === 0 || undefined}>
          <div className="wn-when">
            <time dateTime={r.date}>{releaseDate(r.date)}</time>
            <span className="wn-ver">v{r.version}</span>
          </div>
          <div className="wn-body">
            {r.groups.map((g) => (
              <section key={g.kind} className="wn-group">
                <span className="wn-tag" data-kind={g.kind.toLowerCase()}>{g.kind}</span>
                <ul>{g.items.map((item, j) => <Item key={j} item={item} />)}</ul>
              </section>
            ))}
          </div>
        </li>
      ))}
    </ol>
  )
}

/** An entry's first sentence. */
const sentence = (text: string) => /^.*?\.(?=\s|$)/.exec(text)?.[0] ?? text

/** The chip's popover, above the chip and right-aligned to it: the newest release's headline and its first line. Not a modal: Escape and a press outside close it. */
export function WhatsNewPopover({ right, y, onAll, onClose }: { right: number; y: number; onAll(): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState(right)
  useLayoutEffect(() => {
    setLeft(Math.max(8, Math.min(right - ref.current!.offsetWidth, innerWidth - ref.current!.offsetWidth - 8)))
    ref.current!.focus()
  }, [right])
  useEffect(() => {
    markSeen()
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.wn-chip')) onClose() }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [onClose])
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
  }
  const latest = RELEASES[0]
  const first = latest.groups[0]?.items[0]
  return (
    <div ref={ref} className="wn-pop" role="dialog" aria-label="What’s new" tabIndex={-1} style={{ left, bottom: innerHeight - y }} onKeyDown={onKey}>
      <div className="wn-pop-meta"><span>v{latest.version}</span><time dateTime={latest.date}>{releaseDate(latest.date)}</time></div>
      <h2>{latest.headline ?? 'What’s new'}</h2>
      {first && <p>{inline(sentence(first.text))}</p>}
      <button type="button" className="wn-pop-all" onClick={() => { onClose(); onAll() }}>See all</button>
    </div>
  )
}
