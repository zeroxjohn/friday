import type { BoardPeople, BoardShared, Person, ShareLink } from '@friday/sync'
import type { AuthUser, BoardSummary } from '../../bridge/types'
import type { ShareApi } from '../ui/shareBridge'

/**
 * A fake of window.fridayDesktop.share for the dev toggle and the share e2e (docs/share-v2.md section 5). Installed as
 * window.__fridayFakeShare; the page reads it only with ?e2e or ?breakui in the URL. It keeps every board's people in
 * memory, answers at once and records each call in calls.
 */
export type FakeShare = {
  me: AuthUser
  share: ShareApi
  presence: Record<string, string[]>
  calls: { name: string; arg: unknown }[]
  /** The next call answers this error once. */
  failNext: { error: string; code: 'signed-out' | 'offline' | 'refused' } | null
}

const API = 'https://friday.jxhn.xyz'
const person = (id: string, name: string, email: string, image: string | null = null): Person => ({ id, name, email, image } as Person)

export const JOHN = person('u-john-1', 'John Nguyen', 'john@lumen.co')
export const MAYA = person('u-maya-2', 'Maya Chen', 'maya@lumen.co')
export const LEO = person('u-leo-3', 'Leo Park', 'leo@lumen.co')
const SAM = person('u-sam-4', 'Sam Ortiz', 'sam@example.com')

type Board = { owner: Person; members: Person[]; invites: { email: string; invitedAt: number }[]; joinByLink: boolean; key: number; link: ShareLink | null }

/** The people of each fixture board; a board the fake does not know is a private board of me. */
function seed(kind: 'demo' | 'worst'): Record<string, Board> {
  const at = Date.now() - 3_600_000
  if (kind === 'demo') {
    return {
      fxs0: { owner: JOHN, members: [MAYA], invites: [{ email: 'leo@lumen.co', invitedAt: at }], joinByLink: false, key: 1, link: null },
      fxs1: { owner: MAYA, members: [JOHN, LEO], invites: [], joinByLink: true, key: 1, link: null },
      fxs2: { owner: JOHN, members: [SAM], invites: [], joinByLink: false, key: 1, link: { kind: 'stored', id: 'k7Qm2xVpR4ab', url: API + '/s/k7Qm2xVpR4ab', storedAt: at, expiresAt: null } as ShareLink },
    }
  }
  const crowd = Array.from({ length: 16 }, (_, i) => person('u-w' + i, WORST_PEOPLE[i % WORST_PEOPLE.length], 'p' + i + '@example.com'))
  return {
    fxs0: {
      owner: JOHN, members: crowd, key: 1, link: { kind: 'live', id: 'k7Qm2xVpR4ab', url: API + '/s/k7Qm2xVpR4ab' } as ShareLink, joinByLink: true,
      invites: [{ email: LONG_EMAIL, invitedAt: at }, { email: 'q@q.io', invitedAt: at }, { email: 'زينب@example.com', invitedAt: at }, { email: 'x@y.co', invitedAt: at }],
    },
    fxs1: { owner: person('u-w-owner', 'زينب الهاشمي', 'zainab@example.com'), members: [JOHN, ...crowd.slice(0, 5)], invites: [], joinByLink: false, key: 1, link: null },
    fxs2: { owner: JOHN, members: [person('u-q', 'Q', 'q@q.io')], invites: [], joinByLink: false, key: 1, link: null },
  }
}

export const LONG_EMAIL = 'aleksandra.wisniewska-kowalczyk.q3@northwind-holdings-intl.example'
const WORST_PEOPLE = ['Aleksandra Wiśniewska-Kowalczyk of Northwind Industries Holdings', 'Q', 'محمد عبد الرحمن', 'יעל כהן', '王小明', 'Nguyễn Thị Thu Hà', '🦊', 'Bartholomew Fitzgerald-Montgomery III']

/** The shared fixture boards for the sidebar, in the shape the library gives them. */
export function sharedBoards(kind: 'demo' | 'worst', board: (i: number, over: Partial<BoardSummary>) => BoardSummary): BoardSummary[] {
  const s = seed(kind)
  const shared = (id: string): BoardShared => ({ role: s[id].owner.id === JOHN.id ? 'owner' : 'member', owner: s[id].owner, members: s[id].members })
  const now = Date.now()
  if (kind === 'demo') {
    return [
      { ...board(0, { title: 'friday architecture', updatedAt: now - 2 * 60_000, activity: 'Maya added a queue' }), id: 'fxs0', shared: shared('fxs0') },
      { ...board(0, { title: 'Launch plan', updatedAt: now - 40 * 60_000, activity: 'Leo edited 3 notes' }), id: 'fxs1', shared: shared('fxs1') },
      { ...board(0, { title: 'Pricing research', updatedAt: now - 2 * 86_400_000, activity: 'Added 4 shapes' }), id: 'fxs2', shared: shared('fxs2') },
    ]
  }
  return [
    { ...board(0, { title: 'Q3 onboarding flow, retries and the dead-letter queue for Northwind Industries Holdings (final, v12, do not edit)', updatedAt: now - 60_000 }), id: 'fxs0', shared: shared('fxs0') },
    { ...board(0, { title: 'خطة الإطلاق للربع الثالث', updatedAt: now - 3_600_000 }), id: 'fxs1', shared: shared('fxs1') },
    { ...board(0, { title: 'Q', updatedAt: now - 86_400_000, elementCount: 0, activity: '' }), id: 'fxs2', shared: shared('fxs2') },
  ]
}

/** Builds the fake and puts it on window. */
export function installFakeShare(kind: 'demo' | 'worst' | 'empty'): FakeShare {
  const boards: Record<string, Board> = kind === 'empty' ? {} : seed(kind)
  const fake: FakeShare = { me: { id: JOHN.id, email: JOHN.email, name: JOHN.name }, presence: kind === 'empty' ? {} : { fxs0: [JOHN.id, MAYA.id], fxs1: [LEO.id] }, calls: [], failNext: null, share: null! }
  const of = (id: string): Board => (boards[id] ??= { owner: JOHN, members: [], invites: [], joinByLink: false, key: 1, link: null })
  const people = (id: string): BoardPeople => {
    const b = of(id)
    const owner = b.owner.id === JOHN.id
    return {
      role: owner ? 'owner' : 'member', owner: b.owner, members: b.members, invites: b.invites, url: API + '/b/' + id, joinByLink: b.joinByLink,
      joinUrl: owner && b.joinByLink ? API + '/b/' + id + '#k=' + ('k' + b.key).padEnd(22, 'Q') : null,
    } as BoardPeople
  }
  const answer = async <T,>(name: string, arg: unknown, value: () => T): Promise<{ ok: true; value: T } | { ok: false; error: string; code: 'signed-out' | 'offline' | 'refused' }> => {
    fake.calls.push({ name, arg })
    await new Promise((r) => setTimeout(r, 120))
    const f = fake.failNext
    fake.failNext = null
    return f ? { ok: false, ...f } : { ok: true, value: value() }
  }
  fake.share = {
    people: (id) => answer('people', id, () => people(id)),
    invite: ({ boardId, email }) => answer('invite', { boardId, email }, () => {
      const b = of(boardId)
      const e = email.trim().toLowerCase()
      if (!b.invites.some((x) => x.email === e) && !b.members.some((m) => m.email === e)) b.invites.push({ email: e, invitedAt: Date.now() })
      return people(boardId)
    }),
    remove: ({ boardId, email }) => answer('remove', { boardId, email }, () => {
      const b = of(boardId)
      b.invites = b.invites.filter((x) => x.email !== email)
      b.members = b.members.filter((m) => m.email !== email)
      return people(boardId)
    }),
    leave: (id) => answer('leave', id, () => { delete boards[id]; return null }),
    setJoinByLink: ({ boardId, on }) => answer('setJoinByLink', { boardId, on }, () => { of(boardId).joinByLink = on; return people(boardId) }),
    resetBoardLink: (id) => answer('resetBoardLink', id, () => { of(id).key++; return people(id) }),
    link: (id) => answer('link', id, () => of(id).link),
    makeLink: (id) => answer('makeLink', id, () => {
      const b = of(id)
      b.link = { kind: 'live', id: b.link?.id ?? 'k7Qm2xVpR4ab', url: API + '/s/' + (b.link?.id ?? 'k7Qm2xVpR4ab') } as ShareLink
      return b.link
    }),
    stopLink: (id) => answer('stopLink', id, () => { of(id).link = null; return null }),
  }
  Object.assign(window, { __fridayFakeShare: fake })
  return fake
}
