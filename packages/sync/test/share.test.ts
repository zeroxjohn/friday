import { describe, expect, it } from 'vitest'
import { LibraryResponse, PullResponse, SyncError } from '../src/protocol'
import { BoardLink, BoardPeople, Email, JoinBoard, SetPeople, ShareLink } from '../src/share'

const john = { id: 'u-john', name: 'John Nguyen', email: 'john@jxhn.xyz', image: null }
const maya = { id: 'u-maya', name: 'Maya Chen', email: 'maya@lumen.co', image: 'https://img.test/maya.png' }

describe('sharing v2 shapes', () => {
  it('reads an email the same however it was typed, and refuses what is not one', () => {
    expect(Email.parse('  Maya@Lumen.CO ')).toBe('maya@lumen.co')
    for (const bad of ['', 'maya', 'maya@', '@lumen.co', 'a b@lumen.co', 'me', 'x'.repeat(250) + '@a.co']) expect(Email.safeParse(bad).success, bad).toBe(false)
  })

  it('a library row carries the people of a shared board, and a row without them is a private board', () => {
    const row = { id: 'b1', rev: 3, title: 'Launch plan', createdAt: 1, updatedAt: 2, deletedAt: null }
    const lib = LibraryResponse.parse({ userId: 'u-maya', boards: [row, { ...row, id: 'b2', shared: { role: 'member', owner: john, members: [maya] } }] })
    expect(lib.boards[0].shared).toBeUndefined()
    expect(lib.boards[1].shared).toEqual({ role: 'member', owner: john, members: [maya] })
    expect(LibraryResponse.safeParse({ userId: 'u', boards: [{ ...row, shared: { role: 'editor', owner: john, members: [] } }] }).success).toBe(false)
  })

  it('a pulled record may name who pushed it, and a record stored before that still reads', () => {
    const page = { epoch: 'epoch-0001', rev: 2, next: 2, more: false }
    const old = { kind: 'el', id: 'box', rev: 1, deleted: false, data: '{}' }
    expect(PullResponse.parse({ ...page, records: [old, { ...old, id: 'arrow', rev: 2, by: 'u-maya' }] }).records.map((r) => r.by)).toEqual([undefined, 'u-maya'])
  })

  it('the Share card reads a board with only its owner, and one with members and open invites', () => {
    const link = { url: 'https://friday.jxhn.xyz/b/b1', joinByLink: false, joinUrl: null }
    expect(BoardPeople.parse({ role: 'owner', owner: john, members: [], invites: [], ...link }).members).toEqual([])
    const shared = BoardPeople.parse({ role: 'owner', owner: john, members: [maya], invites: [{ email: 'leo@lumen.co', invitedAt: 5 }], ...link })
    expect(shared.invites).toEqual([{ email: 'leo@lumen.co', invitedAt: 5 }])
    expect(BoardPeople.safeParse({ role: 'owner', owner: john, members: [{ ...maya, id: null }], invites: [], ...link }).success).toBe(false)
  })

  it('the Share card reads the board link and whether anyone with it can join, and the switch sends only that', () => {
    const people = { role: 'owner', owner: john, members: [], invites: [] }
    const joinUrl = 'https://friday.jxhn.xyz/b/b1#k=0123456789abcdefABCDEF'
    expect(BoardPeople.parse({ ...people, url: 'https://friday.jxhn.xyz/b/b1', joinByLink: true, joinUrl })).toMatchObject({ url: 'https://friday.jxhn.xyz/b/b1', joinByLink: true, joinUrl })
    expect(BoardPeople.safeParse(people).success, 'no link and no switch').toBe(false)
    expect(BoardPeople.safeParse({ ...people, url: 'https://friday.jxhn.xyz/b/b1', joinByLink: true }).success, 'no join link').toBe(false)
    expect(SetPeople.parse({ joinByLink: true })).toEqual({ joinByLink: true })
    expect(SetPeople.parse({ resetJoinKey: true })).toEqual({ resetJoinKey: true })
    for (const bad of [{}, { joinByLink: 'yes' }, { joinByLink: true, members: [] }, { resetJoinKey: false }]) expect(SetPeople.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
  })

  it('a join call carries the key of the join link, or none for an invite', () => {
    expect(JoinBoard.parse({})).toEqual({})
    expect(JoinBoard.parse({ key: '0123456789abcdefABCDEF' })).toEqual({ key: '0123456789abcdefABCDEF' })
    for (const key of ['short', '0123456789abcdefABCDE_', '0123456789abcdefABCDEFG']) expect(JoinBoard.safeParse({ key }).success, key).toBe(false)
    expect(JoinBoard.safeParse({ key: '0123456789abcdefABCDEF', board: 'b1' }).success).toBe(false)
  })

  it('a link is live, or a stored copy from friday 0.20.0 with the time it was frozen', () => {
    const live = { kind: 'live', id: 'k7Qm2xVpR4ab', url: 'https://friday.jxhn.xyz/s/k7Qm2xVpR4ab' }
    expect(ShareLink.parse(live)).toEqual(live)
    expect(ShareLink.parse({ ...live, kind: 'stored', storedAt: 9, expiresAt: null })).toMatchObject({ kind: 'stored', storedAt: 9 })
    expect(ShareLink.safeParse({ ...live, kind: 'stored' }).success).toBe(false)
    expect(BoardLink.parse({ link: null }).link).toBeNull()
    expect(BoardLink.parse({ link: live }).link).toEqual(live)
  })

  it('an error can say forbidden and rate-limited', () => {
    for (const code of ['forbidden', 'rate-limited']) expect(SyncError.parse({ error: { code, message: 'no' } }).error.code).toBe(code)
  })
})
