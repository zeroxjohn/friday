import { useEffect, useState } from 'react'
import type { UpdateAvailable } from '../../../bridge/types'
import { Svg } from '../icons'
import type { SettingsSection } from './section'

const RELEASES = 'https://github.com/zeroxjohn/friday-releases/releases'

/** Settings → About: this build's version, a newer release when there is one, and every release. */
function About() {
  const [info, setInfo] = useState<{ version: string; electron: string } | null>(null)
  const [update, setUpdate] = useState<UpdateAvailable | null>(null)
  useEffect(() => {
    const app = window.fridayDesktop?.app
    if (!app) return
    let dead = false
    void app.info().then((i) => { if (!dead) setInfo(i) }, () => {})
    void app.update().then((u) => { if (!dead) setUpdate(u) }, () => {})
    const off = app.onUpdate(({ state }) => { if (state.status === 'available') setUpdate(state) })
    return () => { dead = true; off() }
  }, [])
  return (
    <section className="prov-card" aria-labelledby="about-head">
      <div className="prov-card-head" id="about-head">friday</div>
      <ul className="prov-list">
        <li className="acct-row about-version">
          <div className="prov-account">
            <span className="prov-who">Version {info?.version ?? '…'}</span>
            <span className="prov-status">{info ? 'Electron ' + info.electron : ''}</span>
          </div>
        </li>
        <li className="acct-row about-update" data-available={update ? '' : undefined}>
          <div className="prov-account">
            <span className="prov-who">{update ? 'friday ' + update.version + ' is available' : 'Updates'}</span>
            <span className="prov-status">{update ? 'Download it, then replace friday in Applications.' : 'friday checks for a newer version when it starts.'}</span>
          </div>
          {update && <button type="button" className="btn" data-primary onClick={() => window.open(update.url)}>Download</button>}
        </li>
        <li className="acct-row">
          <div className="prov-account">
            <span className="prov-who">Releases</span>
            <span className="prov-status">Every version, with its notes and downloads.</span>
          </div>
          <a className="btn about-link" href={RELEASES} target="_blank" rel="noreferrer">Open releases</a>
        </li>
      </ul>
    </section>
  )
}

export const section: SettingsSection = {
  id: 'about',
  label: 'About',
  order: 90,
  // Lucide info
  icon: <Svg size={16}><circle cx="12" cy="12" r="9" /><path d="M12 16v-4" /><path d="M12 8h.01" /></Svg>,
  Page: About,
}
