import type { ReactNode } from 'react'
import changelog from '../../../../../../CHANGELOG.md?raw'
import { parseChangelog, releaseDate, type ChangeItem } from './changelog'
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
