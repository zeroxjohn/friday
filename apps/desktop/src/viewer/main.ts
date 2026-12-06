// The browser pages of friday's two links (docs/share-v2.md), at friday.jxhn.xyz:
// - /s/<id>, an offline link: signed out, a card with the title and the owner's name from /v1/s/<id>/card; signed in,
//   a view-only canvas from /v1/s/<id> and Open in friday, which makes the reader's own copy.
// - /b/<id>, a shared board: signed out, a card that names nothing of the board; signed in, the board from /v1/b/<id>,
//   after a join call when the person is not on it yet. The board stays live: a bell on the board's socket, or a poll
//   every LIVE.pollMs while the socket is down, reads it again.
// Sign-in is an email code on the page itself (it makes the account of a person who has none), so the person never
// leaves the link. The canvas is the app's own renderer (canvas/render.ts): drag or scroll to pan, pinch or ⌘-scroll to
// zoom. Built by apps/api/scripts/build-client.mjs into apps/api/public/viewer.
import '../renderer/styles/tokens.css'
import '../renderer/styles/app.css'
import './viewer.css'
import { afterClose, LIVE, LiveBell, liveUrl, PROTOCOL, retryDelay } from '@friday/sync'
import type { BoardId, Person } from '@friday/sync'
import { onImagesChanged, setFileSource } from '../renderer/canvas/images'
import { CanvasLayers } from '../renderer/canvas/layers'
import { laidOut } from '../renderer/canvas/layout'
import { cachedBounds, renderStatic } from '../renderer/canvas/render'
import type { Element, Viewport } from '../renderer/canvas/types'
import { onEmbedsLoaded } from '../renderer/embeds/load'

/** What both views have: LinkView (/v1/s/<id>) and SharedBoardView (/v1/b/<id>). */
interface View { title: string; ownerName: string; rev?: number; elements: string[]; files?: string[]; people?: Person[] }
interface Session { user: { email: string } }

const GET_FRIDAY = 'https://github.com/zeroxjohn/friday-releases/releases/latest'
const MIN_ZOOM = 0.1, MAX_ZOOM = 8
const svg = (body: string) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
const ICON = {
  minus: svg('<path d="M5 12h14"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  eye: svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  open: svg('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  download: svg('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>'),
}

const dark = matchMedia('(prefers-color-scheme: dark)')
const setTheme = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light' }
setTheme()
dark.addEventListener('change', setTheme)

const root = document.getElementById('root')!
const [, kind, rawId = ''] = location.pathname.split('/')
const id = decodeURIComponent(rawId)
const board = kind === 'b'
/** A board link made while "Anyone with the link can join" is on carries its join key: /b/<id>#k=<key>. */
const key = new URLSearchParams(location.hash.slice(1)).get('k')
const text = (s: string) => { const d = document.createElement('div'); d.textContent = s; return d.innerHTML }
const openHref = board ? 'friday://board/' + encodeURIComponent(id) : 'friday://import?snapshot=' + encodeURIComponent(id)
const api = (path: string, init: RequestInit = {}) => fetch(path, { credentials: 'same-origin', ...init })
const postJson = (path: string, body: unknown) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** What the page shows now: its stop, which ends its socket, timers and listeners before the next view. */
let leave: (() => void) | null = null

function screen(html: string) {
  leave?.()
  leave = null
  document.title = 'friday'
  root.innerHTML = `<div class="vw-page"><main class="vw-card" aria-live="polite"><p class="welcome-label"><span class="sq"></span>friday</p>${html}<p class="vw-error" role="alert" hidden></p></main></div>`
}
function fail(message: string, note = 'Reload the page to try again.') {
  screen(`<h1>${text(message)}</h1><p class="vw-note">${text(note)}</p>`)
}
function showError(message: string) {
  const e = root.querySelector<HTMLElement>('.vw-error')
  if (e) { e.textContent = message; e.hidden = false }
}
/** Disables the button while its step runs, so a double click never sends two codes. */
async function busy(button: HTMLButtonElement | null, fn: () => Promise<void>) {
  if (button) button.disabled = true
  try { await fn() } catch { showError('friday could not be reached. Check your connection and try again.') } finally { if (button) button.disabled = false }
}

async function session(): Promise<Session | null> {
  const r = await api('/api/auth/get-session')
  return r.ok ? ((await r.json()) as Session | null) : null
}

// ---------- signed out: the card, then an email code on the same page ----------

async function signedOut() {
  if (board) return askEmail()
  const r = await api('/v1/s/' + encodeURIComponent(id) + '/card').catch(() => null)
  const card = r?.ok ? ((await r.json()) as { title: string; ownerName: string }) : null
  screen(`
    <h1>${card ? `${text(card.ownerName || 'Someone')} sent you a copy of <strong>${text(card.title)}</strong>` : 'Someone sent you a copy of a friday board'}</h1>
    <p class="vw-note">Sign in to preview it here, or open it in friday to get your own copy.</p>
    <div class="vw-stack">
      <button class="btn" data-primary data-wide id="to-email" type="button">Sign in to preview</button>
      <a class="btn" data-wide href="${openHref}">Open in friday</a>
    </div>`)
  root.querySelector('#to-email')!.addEventListener('click', () => askEmail())
}

function askEmail() {
  screen(`
    <h1>${board ? 'Sign in to open this board' : 'Sign in to preview'}</h1>
    <p class="vw-note">${board ? 'Someone shared a friday board with you. ' : ''}We'll email you a code. A new email makes a friday account.</p>
    <form class="vw-stack" id="email-form">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="email" required placeholder="you@example.com">
      <button class="btn" data-primary data-wide type="submit">Email me a code</button>
    </form>`)
  const form = root.querySelector<HTMLFormElement>('#email-form')!
  const input = form.querySelector<HTMLInputElement>('input')!
  input.focus()
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void busy(form.querySelector('button'), async () => {
      const email = input.value.trim()
      const r = await postJson('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' })
      if (!r.ok) return showError(r.status === 429 ? 'Too many codes. Wait a minute and try again.' : 'friday could not send the code. Check the address.')
      askCode(email)
    })
  })
}

function askCode(email: string) {
  screen(`
    <h1>Check your email</h1>
    <p class="vw-note">We sent a 6-digit code to <strong>${text(email)}</strong>. It works for 10 minutes.</p>
    <form class="vw-stack" id="code-form">
      <label for="code">Code</label>
      <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="123456">
      <button class="btn" data-primary data-wide type="submit">Continue</button>
    </form>
    <button class="btn" data-quiet id="other-email" type="button">Use a different email</button>`)
  const form = root.querySelector<HTMLFormElement>('#code-form')!
  const input = form.querySelector<HTMLInputElement>('input')!
  input.focus()
  root.querySelector('#other-email')!.addEventListener('click', () => askEmail())
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void busy(form.querySelector('button'), async () => {
      const r = await postJson('/api/auth/sign-in/email-otp', { email, otp: input.value.trim() })
      if (!r.ok) return showError(r.status === 403 ? 'Too many tries. Ask for a new code.' : 'That code is wrong or expired.')
      await boot()
    })
  })
}

// ---------- signed in ----------

function noAccess(email: string) {
  screen(`
    <h1>${key ? 'This link was reset or is invalid' : "You don't have access"}</h1>
    <p class="vw-note">You're signed in as <strong>${text(email)}</strong>. ${key ? 'Ask the person who shared it for a new link.' : 'Ask the person who shared this board to invite this email.'}</p>
    <button class="btn" data-wide id="switch" type="button">Use another account</button>`)
  const b = root.querySelector<HTMLButtonElement>('#switch')!
  b.addEventListener('click', () => busy(b, async () => {
    await postJson('/api/auth/sign-out', {})
    askEmail()
  }))
}

const boardPath = (rev?: number) => '/v1/b/' + encodeURIComponent(id) + (rev === undefined ? '' : '?rev=' + rev)

/** /b/<id>: the board, or on a 404 the join call and the board again. No answer says whether the board exists. */
async function openBoard(me: Session) {
  let r = await api(boardPath())
  if (r.status === 404) {
    const join = await postJson('/v1/b/' + encodeURIComponent(id) + '/join', key ? { key } : {})
    if (join.status === 401) return signedOut()
    if (join.status !== 204) return noAccess(me.user.email)
    r = await api(boardPath())
  }
  if (r.status === 401) return signedOut()
  if (r.status === 404) return noAccess(me.user.email)
  if (!r.ok) return fail('friday could not open this board.')
  show((await r.json()) as View)
}

async function openLink() {
  const r = await api('/v1/s/' + encodeURIComponent(id))
  if (r.status === 401) return signedOut()
  if (r.status === 404) return fail('This link was stopped, or never existed.', 'Ask the person who shared it for a new link.')
  if (!r.ok) return fail('friday could not open this link.')
  show((await r.json()) as View)
}

async function boot() {
  try {
    const me = await session()
    if (!me) return await signedOut()
    await (board ? openBoard(me) : openLink())
  } catch {
    fail('friday could not reach this link.', 'Check your connection and reload.')
  }
}

// ---------- the canvas ----------

const tones = ['var(--fd-data-1)', 'var(--fd-data-3)', 'var(--fd-data-5)']
const tone = (userId: string) => tones[[...userId].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % tones.length]

/** The people's avatars, owner first, the first five; a ring on those with the board open now. */
function avatars(people: Person[], here: Set<string>) {
  const shown = people.slice(0, 5)
  return shown.map((p) => {
    const name = p.name || p.email
    const face = p.image ? `<img src="${text(p.image)}" alt="" referrerpolicy="no-referrer">` : text(name.trim().charAt(0).toUpperCase())
    const now = here.has(p.id)
    return `<span class="vw-avatar" style="--tone:${tone(p.id)}" title="${text(name)}${now ? ' · here now' : ''}"${now ? ' data-here' : ''}>${face}</span>`
  }).join('') + (people.length > shown.length ? `<span class="vw-avatar" data-more>+${people.length - shown.length}</span>` : '')
}

function show(first: View) {
  leave?.()
  const fileBase = `/v1/${kind}/${encodeURIComponent(id)}/f/`
  let v = first
  let names = new Set(v.files ?? [])
  setFileSource((fileId, which) => {
    const all = v.files ?? []
    const pick = which === 'display'
      ? [fileId + '-render.webp', fileId + '-p1.png'].find((n) => names.has(n)) ?? all.find((n) => n.startsWith(fileId + '.'))
      : which === 'original' ? all.find((n) => n.startsWith(fileId + '.')) : fileId + '-' + which + '.png'
    return fileBase + (pick ?? 'missing')
  })
  let elements = laidOut(v.elements.map((e) => JSON.parse(e) as Element))
  let here = new Set<string>()

  root.innerHTML = `
    <main class="vw">
      <canvas class="canvas-static vw-canvas"></canvas>
      <header class="vw-bar">
        <div class="vw-id">
          <span class="vw-mark"><span class="sq"></span>FRIDAY</span>
          <span class="vw-sep"></span>
          <h1 class="vw-title"></h1>
          <span class="vw-meta"></span>
        </div>
        <div class="vw-end">
          ${board ? '<div class="vw-people" role="group" aria-label="People on this board"></div>' : ''}
          ${board ? `<a class="vw-btn" href="${GET_FRIDAY}" target="_blank" rel="noreferrer">${ICON.download}Get friday</a>` : ''}
          <a class="vw-btn" data-primary href="${openHref}" title="${board ? 'Open this board in friday' : 'Opens friday and makes your own copy of this board'}">${ICON.open}Open in friday</a>
        </div>
      </header>
      <footer class="bottom-left">
        <div class="pill-group" role="group" aria-label="Zoom">
          <button class="chip-btn" data-zoom="-1" aria-label="Zoom out">${ICON.minus}</button>
          <button class="zoom-value" data-zoom="fit" aria-label="Fit the board" title="Fit the board"></button>
          <button class="chip-btn" data-zoom="1" aria-label="Zoom in">${ICON.plus}</button>
        </div>
      </footer>
      <div class="vw-viewonly">${ICON.eye}<span><b>Preview</b> · open it in friday to edit it and to read the agent chat</span></div>
    </main>`

  const canvas = root.querySelector<HTMLCanvasElement>('.vw-canvas')!
  const zoomValue = root.querySelector<HTMLButtonElement>('.zoom-value')!
  const people = root.querySelector<HTMLDivElement>('.vw-people')
  const ctx = canvas.getContext('2d')!
  const layers = new CanvasLayers(canvas, ctx)
  let vp: Viewport = { scrollX: 0, scrollY: 0, zoom: 1 }
  let w = 0, h = 0, frame = 0

  const chrome = () => {
    document.title = v.title + ' · friday'
    canvas.setAttribute('aria-label', v.title + ', a friday board, view only')
    root.querySelector('.vw-title')!.textContent = v.title
    root.querySelector('.vw-meta')!.textContent = v.ownerName
    if (people) people.innerHTML = avatars(v.people ?? [], here)
  }
  const draw = () => {
    frame = 0
    const dpr = devicePixelRatio || 1
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    renderStatic(ctx, elements, vp, w, h, dpr, { dark: dark.matches, layers })
    zoomValue.textContent = Math.round(vp.zoom * 100) + '%'
  }
  const redraw = () => { frame ||= requestAnimationFrame(draw) }

  const fit = () => {
    if (!elements.length) { vp = { scrollX: w / 2, scrollY: h / 2, zoom: 1 }; return redraw() }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const e of elements) {
      const b = cachedBounds(e)
      minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY)
    }
    const pad = 96
    const zoom = Math.min(1, Math.max(MIN_ZOOM, Math.min((w - pad * 2) / (maxX - minX || 1), (h - pad * 2) / (maxY - minY || 1))))
    vp = { zoom, scrollX: w / 2 / zoom - (minX + maxX) / 2, scrollY: h / 2 / zoom - (minY + maxY) / 2 }
    redraw()
  }

  const zoomAt = (next: number, sx: number, sy: number) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))
    const wx = sx / vp.zoom - vp.scrollX, wy = sy / vp.zoom - vp.scrollY
    vp = { zoom, scrollX: sx / zoom - wx, scrollY: sy / zoom - wy }
    redraw()
  }

  const size = () => { w = innerWidth; h = innerHeight; canvas.style.width = w + 'px'; canvas.style.height = h + 'px'; redraw() }
  const theme = () => redraw()
  addEventListener('resize', size)
  dark.addEventListener('change', theme)
  chrome()
  size()
  fit()

  root.querySelectorAll<HTMLButtonElement>('[data-zoom]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.zoom === 'fit') return fit()
    zoomAt(vp.zoom * (b.dataset.zoom === '1' ? 1.25 : 0.8), w / 2, h / 2)
  }))
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) return zoomAt(vp.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY)
    vp = { ...vp, scrollX: vp.scrollX - e.deltaX / vp.zoom, scrollY: vp.scrollY - e.deltaY / vp.zoom }
    redraw()
  }, { passive: false })

  // drag pans; two fingers pinch about their midpoint
  const pointers = new Map<number, { x: number; y: number }>()
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); canvas.dataset.dragging = '' })
  canvas.addEventListener('pointermove', (e) => {
    const was = pointers.get(e.pointerId)
    if (!was) return
    const before = [...pointers.values()]
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (before.length === 2) {
      const after = [...pointers.values()]
      const dist = (p: typeof before) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1
      zoomAt(vp.zoom * dist(after) / dist(before), (after[0].x + after[1].x) / 2, (after[0].y + after[1].y) / 2)
      return
    }
    vp = { ...vp, scrollX: vp.scrollX + (e.clientX - was.x) / vp.zoom, scrollY: vp.scrollY + (e.clientY - was.y) / vp.zoom }
    redraw()
  })
  const up = (e: PointerEvent) => { pointers.delete(e.pointerId); if (!pointers.size) delete canvas.dataset.dragging }
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('pointercancel', up)

  onImagesChanged(redraw)
  onEmbedsLoaded(redraw)
  void document.fonts.ready.then(redraw)
  document.fonts.addEventListener('loadingdone', redraw)

  const stopLive = board
    ? live({
      rev: () => v.rev ?? 0,
      update: (next) => {
        v = next
        names = new Set(v.files ?? [])
        elements = laidOut(v.elements.map((e) => JSON.parse(e) as Element))
        chrome()
        redraw()
      },
      presence: (ids) => { here = new Set(ids); chrome() },
    })
    : () => {}
  leave = () => {
    stopLive()
    removeEventListener('resize', size)
    dark.removeEventListener('change', theme)
  }
}

// ---------- live: the board's doorbell, and a poll while it is down ----------

/**
 * Keeps an open /b/ page on the board's latest rev (docs/share-v2.md section 4). The socket carries no board data: a
 * bell with another rev reads the board again with ?rev=, which answers 204 while nothing changed. While the socket is
 * not up, the page reads every LIVE.pollMs. A hidden tab holds no socket and reads nothing; it reads once when it shows
 * again. Returns the stop.
 */
function live(page: { rev: () => number; update: (v: View) => void; presence: (ids: string[]) => void }) {
  let ws: WebSocket | null = null
  let up = false
  let attempt = 0
  let stopped = false
  let poll = 0, retry = 0, ping = 0, dead = 0
  let reading: Promise<void> | null = null
  let again = false

  const read = async (): Promise<void> => {
    if (reading) { again = true; return }
    reading = (async () => {
      try {
        const r = await api(boardPath(page.rev()))
        if (stopped || r.status === 204) return
        if (r.ok) return page.update((await r.json()) as View)
        if (r.status === 401 || r.status === 404) void boot()
      } catch { /* offline: the next poll or bell reads again */ }
    })()
    await reading
    reading = null
    if (again && !stopped) { again = false; await read() }
  }

  const startPoll = () => { if (!poll && !up && !document.hidden) poll = window.setInterval(() => void read(), LIVE.pollMs) }
  const stopPoll = () => { clearInterval(poll); poll = 0 }
  const dropSocket = () => {
    clearInterval(ping); clearTimeout(dead); ping = dead = 0
    if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(1000); ws = null }
    up = false
  }
  const armDead = () => { clearTimeout(dead); dead = window.setTimeout(() => ws?.close(), LIVE.keepAlive.deadMs) }

  const connect = () => {
    retry = 0
    if (stopped || document.hidden || ws) return
    const socket = new WebSocket(liveUrl(location.origin, id as BoardId), [LIVE.subprotocol])
    ws = socket
    socket.onopen = () => {
      socket.send(JSON.stringify({ type: 'hello', protocol: PROTOCOL }))
      ping = window.setInterval(() => socket.send(LIVE.keepAlive.send), LIVE.keepAlive.everyMs)
      armDead()
    }
    socket.onmessage = (e) => {
      armDead()
      if (e.data === LIVE.keepAlive.answer) return
      let bell: LiveBell
      try { bell = LiveBell.parse(JSON.parse(String(e.data))) } catch { return }
      attempt = 0
      up = true
      stopPoll()
      page.presence(bell.presence)
      if (bell.rev !== page.rev()) void read()
    }
    socket.onclose = (e) => {
      dropSocket()
      if (stopped || document.hidden) return
      startPoll()
      if (afterClose(e.code) === 'stop') return
      retry = window.setTimeout(connect, retryDelay(attempt++))
    }
  }

  const visibility = () => {
    if (document.hidden) {
      dropSocket(); stopPoll(); clearTimeout(retry); retry = 0
      return
    }
    void read()
    startPoll()
    connect()
  }
  document.addEventListener('visibilitychange', visibility)
  if (!document.hidden) { startPoll(); connect() }

  return () => {
    stopped = true
    document.removeEventListener('visibilitychange', visibility)
    dropSocket(); stopPoll(); clearTimeout(retry)
  }
}

void boot()
