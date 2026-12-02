import { beforeAll, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import type { BoardPeople, ShareLink } from '@friday/sync'
import type { ShareView } from '../src/renderer/ui/ShareDialog'

// the card's words and states (docs/share-v2.md): ShareBody renders a state, without the bridge reads and the spring
vi.stubGlobal('window', { location: { search: '' } })
vi.stubGlobal('location', { search: '' })
let ShareBody: (v: ShareView) => unknown
let avatar: typeof import('../src/renderer/ui/Avatar')
beforeAll(async () => {
  ShareBody = (await import('../src/renderer/ui/ShareDialog')).ShareBody as never
  avatar = await import('../src/renderer/ui/Avatar')
})

const john = { id: 'u-john', name: 'John Nguyen', email: 'john@lumen.co', image: null } as BoardPeople['owner']
const maya = { id: 'u-maya', name: 'Maya Chen', email: 'maya@lumen.co', image: null } as BoardPeople['owner']
const people = (over: Partial<BoardPeople> = {}): BoardPeople => ({
  role: 'owner', owner: john, members: [], invites: [], url: 'https://friday.jxhn.xyz/b/b1', joinByLink: false, joinUrl: null, ...over,
} as BoardPeople)
const noop = () => {}
const view = (over: Partial<ShareView> = {}): ShareView => ({
  auth: 'signed-in', me: 'u-john', people: people(), link: null, here: new Set(), busy: null, armed: null, copied: null, error: null, email: '',
  onEmail: noop, onInvite: noop, onRemove: noop, onSwitch: noop, onCopyOnline: noop, onCopyOffline: noop, onLeave: noop, ...over,
})
const html = (over: Partial<ShareView> = {}) => renderToStaticMarkup(createElement(ShareBody as never, view(over)))
const text = (over: Partial<ShareView> = {}) => html(over).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')
const shared = people({ members: [maya], invites: [{ email: 'leo@lumen.co', invitedAt: 1 }] })
const live: ShareLink = { kind: 'live', id: 'k7Qm2xVpR4ab', url: 'https://friday.jxhn.xyz/s/k7Qm2xVpR4ab' } as ShareLink
const stored: ShareLink = { kind: 'stored', id: 'k7Qm2xVpR4ab', url: 'https://friday.jxhn.xyz/s/k7Qm2xVpR4ab', storedAt: 1, expiresAt: null } as ShareLink

describe('the Share card', () => {
  it('signed out: one sentence and Sign in, nothing else', () => {
    expect(text({ auth: 'signed-out', people: null })).toBe('|Sign in to friday to share this board.|Sign in|')
    expect(text({ auth: 'signing-in', people: null })).toContain('Finish signing in in your browser…')
  })

  it('a private board: Invite, the owner, Anyone with the link on View, the two links; no descriptions, no Reset link', () => {
    const t = text()
    expect(t).toBe('|Invite|J|John Nguyen| (you)|Owner|Anyone with the link|View|Edit|Online link|Offline link|')
    expect(html()).toContain('placeholder="Add people by email"')
    expect(html()).toMatch(/aria-checked="true"[^>]*>View</)
  })

  it('shared as owner: the owner, a member, a pending invite, Remove on the two others', () => {
    const t = text({ people: shared, here: new Set(['u-maya']) })
    expect(t).toContain('|J|John Nguyen| (you)|Owner|M|Maya Chen|Remove|L|leo@lumen.co|Invited|Remove|')
    expect(html({ people: shared })).toContain('aria-label="Remove leo@lumen.co"')
  })

  it('shared as member: no Invite, no Remove, no offline link, Anyone with the link as text, Leave board', () => {
    const m = people({ role: 'member', owner: maya, members: [john], joinByLink: true })
    const t = text({ people: m })
    expect(t).toBe('|M|Maya Chen|Owner|J|John Nguyen| (you)|Anyone with the link|Can edit|Online link|Leave board|')
    expect(html({ people: m })).toContain('data-one="true"')
    expect(html({ people: m })).not.toContain('radiogroup')
    expect(text({ people: people({ role: 'member', owner: maya, members: [john] }) })).toContain('|Anyone with the link|Can view|')
    expect(text({ people: m, armed: 'leave' })).toContain('Leave board?')
  })

  it('Edit on, and a copy shows Copied on its button', () => {
    const on = people({ members: [maya], joinByLink: true, joinUrl: 'https://friday.jxhn.xyz/b/b1#k=0123456789abcdefghijkl' })
    expect(html({ people: on })).toMatch(/aria-checked="true"[^>]*>Edit</)
    expect(text({ copied: 'online' })).toContain('|Copied|Offline link|')
    expect(text({ copied: 'offline' })).toContain('|Online link|Copied|')
    expect(text({ busy: 'copy' })).toContain('|Online link|Copying…|')
  })

  it('an error shows as one line, as the bridge says it', () => {
    expect(html({ error: 'friday could not reach friday.jxhn.xyz.' })).toContain('<p class="share-error" role="alert">friday could not reach friday.jxhn.xyz.</p>')
  })

  it('has none of the 0.20.0 words', () => {
    for (const v of [view(), view({ people: shared, link: live }), view({ link: stored })]) {
      expect(text(v)).not.toMatch(/Reset link|Stop link|Everyone here|Work on this board/)
      expect(text(v)).not.toMatch(/snapshot|frozen|freeze|Expires|Update link|Import a copy|Revoke/i)
    }
  })
})

describe('Avatar', () => {
  it('gives one id one of the three tones, always the same', () => {
    const tones = new Set(['var(--fd-data-1)', 'var(--fd-data-3)', 'var(--fd-data-5)'])
    for (const id of ['u-john', 'u-maya', 'u-leo', 'x']) {
      expect(tones.has(avatar.toneOf(id))).toBe(true)
      expect(avatar.toneOf(id)).toBe(avatar.toneOf(id))
    }
    expect(new Set(Array.from({ length: 30 }, (_, i) => avatar.toneOf('u' + i))).size).toBe(3)
  })

  it('takes the first letter as the person reads it', () => {
    expect(avatar.initialOf({ id: 'a', name: 'maya chen', image: null })).toBe('M')
    expect(avatar.initialOf({ id: 'a', name: '  ', image: null })).toBe('?')
    expect(avatar.initialOf({ email: 'leo@lumen.co' })).toBe('L')
    expect(avatar.initialOf({ id: 'a', name: '👩🏽‍💻 Dev', image: null })).toBe('👩🏽‍💻')
    expect(avatar.initialOf({ id: 'a', name: 'زينب', image: null })).toBe('ز')
  })

  it('draws an open invite without a tone', () => {
    const h = renderToStaticMarkup(createElement(avatar.Avatar, { p: { email: 'leo@lumen.co' } }))
    expect(h).toContain('data-invite="true"')
    expect(h).not.toContain('--av-tone')
  })
})
