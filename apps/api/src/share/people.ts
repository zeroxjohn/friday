import { BoardId, Email, SetPeople, SHARE_LIMITS } from '@friday/sync'
import type { BoardPeople, BoardShared, Invite, Person } from '@friday/sync'
import { sendEmail } from '../email'
import type { Env } from '../env'
import type { AuthedUser } from '../session'
import { handle, issues, NO_STORE, readJson, Refusal } from '../sync/http'
import { access, boardStub, type Access } from './access'

// The people of a shared board (docs/share-v2.md): GET /v1/boards/<id>/people; PUT /v1/boards/<id>/people with
// SetPeople, the switch "Anyone with the link can join" and Reset link; PUT and DELETE /v1/boards/<id>/people/<email>,
// an invite and a removal; and DELETE /v1/boards/<id>/people/me to leave. Each answers BoardPeople, leave 204.

const HOUR_MS = 3_600_000
const BODY_BYTES = 1024
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** A join key: 22 characters from 62, each byte taken only below 248 so every character is equally likely. */
function newJoinKey() {
  let key = ''
  while (key.length < 22) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 248 && key.length < 22) key += ALPHABET[b % 62]
  return key
}

export const boardUrl = (env: Env, boardId: string) => new URL('/b/' + boardId, env.BASE_URL).href

type PersonRow = Person & { boardId: string; isOwner: number }

/** The owner and the members of each of these shared boards, in one D1 read: for the library. */
export async function peopleOf(env: Env, boardIds: string[]): Promise<Map<string, Omit<BoardShared, 'role'>>> {
  const { results } = await env.DB.prepare(`select s.board_id as boardId, 1 as isOwner, u.id, u.name, u.email, u.image, 0 as at
      from board_share s join "user" u on u.id = s.owner_id where s.board_id in (select value from json_each(?1))
    union all
    select m.board_id, 0, u.id, u.name, u.email, u.image, m.joined_at
      from board_member m join "user" u on u.id = m.user_id where m.board_id in (select value from json_each(?1))
    order by boardId, isOwner desc, at, email`).bind(JSON.stringify(boardIds)).all<PersonRow>()
  const people = new Map<string, Omit<BoardShared, 'role'>>()
  for (const { boardId, isOwner, ...p } of results) {
    const person = { id: p.id, name: p.name, email: p.email, image: p.image ?? null } as Person
    if (isOwner) people.set(boardId, { owner: person, members: [] })
    else people.get(boardId)?.members.push(person)
  }
  return people
}

/**
 * An open invite becomes a membership (docs/share-v2.md): every open invite for this account's email, once the email is
 * verified. The library read and the join call run it; there is no accept step.
 */
export async function bindInvites(env: Env, userId: string) {
  await env.DB.prepare(`update board_member set user_id = ?1, joined_at = ?2
    where user_id is null and email = (select lower(trim(email)) from "user" where id = ?1 and "emailVerified" = 1)`).bind(userId, Date.now()).run()
}

async function boardPeople(env: Env, a: Access, boardId: BoardId): Promise<BoardPeople> {
  const shared = 'exists (select 1 from board_share s where s.board_id = ?1 and s.owner_id = ?2)'
  const [owner, members, invites, share] = await env.DB.batch([
    env.DB.prepare('select id, name, email, image from "user" where id = ?2 and ?1 = ?1').bind(boardId, a.ownerId),
    env.DB.prepare(`select u.id, u.name, u.email, u.image from board_member m join "user" u on u.id = m.user_id
      where m.board_id = ?1 and ${shared} order by m.joined_at, m.email`).bind(boardId, a.ownerId),
    env.DB.prepare(`select email, invited_at as invitedAt from board_member where board_id = ?1 and user_id is null and ${shared} order by invited_at, email`).bind(boardId, a.ownerId),
    env.DB.prepare('select join_by_link as joinByLink, join_key as joinKey from board_share where board_id = ?1 and owner_id = ?2').bind(boardId, a.ownerId),
  ])
  const [o] = owner.results as Person[]
  if (!o) throw new Refusal(404, 'not-found', 'no board with this id')
  const link = (share.results as { joinByLink: number; joinKey: string | null }[])[0]
  const url = boardUrl(env, boardId)
  const person = (p: Person) => ({ id: p.id, name: p.name, email: p.email, image: p.image ?? null }) as Person
  return {
    role: a.role,
    owner: person(o),
    members: (members.results as Person[]).map(person),
    invites: invites.results as Invite[],
    url,
    joinByLink: !!link?.joinByLink,
    joinUrl: a.role === 'owner' && link?.joinByLink && link.joinKey ? `${url}#k=${link.joinKey}` : null,
  }
}

/** The board's title from its cloud copy; a board with none is not in the cloud yet, and cannot be shared. */
async function inCloud(env: Env, a: Access, boardId: BoardId) {
  const title = await boardStub(env, a, boardId).title({ userId: a.ownerId, boardId })
  if (title === null) throw new Refusal(404, 'not-found', 'this board is not in the cloud yet: let it sync first')
  return title
}

function emailOf(raw: string) {
  const email = Email.safeParse(raw)
  if (!email.success) throw new Refusal(400, 'bad-request', 'not an email address')
  return email.data
}

/** One more invite in this account's hour, in D1's rateLimit table: a fixed window that starts at the first invite. */
async function countInvite(env: Env, userId: string) {
  const key = 'friday:invites:' + userId
  const row = await env.DB.prepare(`insert into "rateLimit" (id, key, count, "lastRequest") values (?1, ?1, 1, ?2)
    on conflict do update set
      count = case when "rateLimit"."lastRequest" <= ?2 - ?3 then 1 else "rateLimit".count + 1 end,
      "lastRequest" = case when "rateLimit"."lastRequest" <= ?2 - ?3 then ?2 else "rateLimit"."lastRequest" end
    returning count`).bind(key, Date.now(), HOUR_MS).first<{ count: number }>()
  if (row!.count > SHARE_LIMITS.invitesPerHour) throw new Refusal(429, 'rate-limited', `an account sends at most ${SHARE_LIMITS.invitesPerHour} invites an hour: try again later`)
}

const full = () => new Refusal(413, 'quota', `a board has at most ${SHARE_LIMITS.members} people besides its owner, open invites counted`)
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 120)

async function invite(env: Env, user: AuthedUser, a: Access, boardId: BoardId, raw: string): Promise<BoardPeople> {
  const email = emailOf(raw)
  const owner = (await env.DB.prepare('select name, email from "user" where id = ?').bind(user.userId).first<{ name: string; email: string }>())!
  if (owner.email.trim().toLowerCase() === email) throw new Refusal(400, 'bad-request', 'this is your own board')
  const title = await inCloud(env, a, boardId)
  const had = await env.DB.prepare('select count(*) as people, sum(email = ?2) as had from board_member where board_id = ?1').bind(boardId, email).first<{ people: number; had: number | null }>()
  if (had!.had) return boardPeople(env, a, boardId)
  if (had!.people >= SHARE_LIMITS.members) throw full()
  await countInvite(env, user.userId)
  const now = Date.now()
  const [, added] = await env.DB.batch([
    env.DB.prepare('insert into board_share (board_id, owner_id, created_at) values (?1, ?2, ?3) on conflict (board_id) do nothing').bind(boardId, user.userId, now),
    env.DB.prepare(`insert into board_member (board_id, email, invited_at) select ?1, ?2, ?3
      where (select count(*) from board_member where board_id = ?1) < ?4 on conflict (board_id, email) do nothing`).bind(boardId, email, now, SHARE_LIMITS.members),
  ])
  if (!added.meta.changes) {
    if (!(await env.DB.prepare('select 1 from board_member where board_id = ? and email = ?').bind(boardId, email).first())) throw full()
    return boardPeople(env, a, boardId)
  }
  const url = boardUrl(env, boardId)
  const [name, board] = [oneLine(owner.name) || owner.email, oneLine(title) || 'Untitled']
  try {
    await sendEmail(env, {
      to: email,
      subject: `${name} invited you to "${board}" on friday`,
      text: `${name} (${owner.email}) invited you to the board "${board}" on friday.\n\nOpen it: ${url}\n\nSign in with this email address (${email}) to see it. If you did not expect this, ignore this email.`,
    })
  } catch (e) {
    console.error('invite mail: the send failed; the invite stands', e)
  }
  return boardPeople(env, a, boardId)
}

async function remove(env: Env, a: Access, boardId: BoardId, raw: string): Promise<BoardPeople> {
  const gone = await env.DB.prepare('delete from board_member where board_id = ? and email = ? returning user_id as userId').bind(boardId, emailOf(raw)).first<{ userId: string | null }>()
  if (gone?.userId) await boardStub(env, a, boardId).kick(gone.userId)
  return boardPeople(env, a, boardId)
}

async function leave(env: Env, user: AuthedUser, a: Access, boardId: BoardId): Promise<Response> {
  if (a.role === 'owner') throw new Refusal(403, 'forbidden', 'the owner cannot leave')
  await env.DB.prepare('delete from board_member where board_id = ? and user_id = ?').bind(boardId, user.userId).run()
  await boardStub(env, a, boardId).kick(user.userId)
  return new Response(null, { status: 204, headers: NO_STORE })
}

async function setPeople(req: Request, env: Env, a: Access, boardId: BoardId): Promise<BoardPeople> {
  const parsed = SetPeople.safeParse(await readJson(req, BODY_BYTES, 'a people body'))
  if (!parsed.success) throw new Refusal(400, 'bad-request', issues(parsed.error))
  const { joinByLink, resetJoinKey } = parsed.data
  const reset = resetJoinKey ? 1 : 0
  if (joinByLink) {
    await inCloud(env, a, boardId)
    await env.DB.prepare(`insert into board_share (board_id, owner_id, created_at, join_by_link, join_key) values (?1, ?2, ?3, 1, ?4)
      on conflict (board_id) do update set join_by_link = 1, join_key = case when ?5 or join_key is null then excluded.join_key else join_key end`)
      .bind(boardId, a.ownerId, Date.now(), newJoinKey(), reset).run()
  } else {
    await env.DB.prepare(`update board_share set join_by_link = coalesce(?2, join_by_link), join_key = case when ?3 then ?4 else join_key end where board_id = ?1`)
      .bind(boardId, joinByLink === undefined ? null : 0, reset, newJoinKey()).run()
    }
  return boardPeople(env, a, boardId)
}

export function peopleRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  const m = /^\/v1\/boards\/([^/]+)\/people(?:\/([^/]+))?$/.exec(path)
  if (!m) return null
  return handle(req, env, async (user) => {
    const id = BoardId.safeParse(m[1])
    if (!id.success) throw new Refusal(400, 'bad-request', 'bad board id')
    let who: string | null = null
    try {
      who = m[2] === undefined ? null : decodeURIComponent(m[2])
    } catch {
      throw new Refusal(400, 'bad-request', 'not an email address')
    }
    const action = req.method === 'GET' && who === null ? 'read' : req.method === 'PUT' ? (who === null ? 'set' : 'invite') : req.method === 'DELETE' && who !== null ? (who === 'me' ? 'leave' : 'remove') : null
    if (!action) throw new Refusal(404, 'not-found', 'no such route')
    const a = await access(env, user.userId, id.data)
    if (!a) throw new Refusal(404, 'not-found', 'no board with this id')
    if (action === 'read') return boardPeople(env, a, id.data)
    if (action === 'leave') return leave(env, user, a, id.data)
    if (a.role !== 'owner') throw new Refusal(403, 'forbidden', 'only the board\'s owner can do this')
    if (action === 'set') return setPeople(req, env, a, id.data)
    if (action === 'invite') return invite(env, user, a, id.data, who!)
    return remove(env, a, id.data, who!)
  })
}
