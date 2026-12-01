import { BoardId, JoinBoard, SHARE_LIMITS } from '@friday/sync'
import type { Env } from '../env'
import { handleViewer, issues, NO_STORE, readJson, Refusal } from '../sync/http'
import { bindInvites } from './people'

// Getting on a shared board from its link (docs/share-v2.md): POST /v1/b/<id>/join with JoinBoard, from the page at
// /b/<id> with the browser's session, or from the app with its token. The caller gets on the board when an open invite
// has the caller's verified email, or when the owner turned on "Anyone with the link can join" and the body has the
// board's join key. The answer is 204 then, and for a person who is on the board already. For anyone else it is 404,
// as for a board that does not exist.

const BODY_BYTES = 256
const notFound = () => new Refusal(404, 'not-found', 'no board with this id')
const bytes = (s: string) => new TextEncoder().encode(s)
/** workerd's constant-time compare, so a wrong key takes as long to refuse whatever its first wrong character. */
const sameKey = (a: string, b: string) =>
  a.length === b.length && (crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBufferView, b: ArrayBufferView): boolean }).timingSafeEqual(bytes(a), bytes(b))

async function join(req: Request, env: Env, userId: string, raw: string) {
  const body = JoinBoard.safeParse(!req.body || req.headers.get('content-length') === '0' ? {} : await readJson(req, BODY_BYTES, 'a join body'))
  if (!body.success) throw new Refusal(400, 'bad-request', issues(body.error))
  const id = BoardId.safeParse(raw)
  if (!id.success) throw notFound()
  const boardId = id.data
  await bindInvites(env, userId)
  const on = () => env.DB.prepare(`select s.owner_id as ownerId, s.join_by_link as joinByLink, s.join_key as joinKey,
      exists (select 1 from board_member m where m.board_id = s.board_id and m.user_id = ?2) as member
    from board_share s where s.board_id = ?1`).bind(boardId, userId).first<{ ownerId: string; joinByLink: number; joinKey: string | null; member: number }>()
  const share = await on()
  if (!share) {
    if (await env.DB.prepare('select 1 from board where user_id = ? and id = ?').bind(userId, boardId).first()) return
    throw notFound()
  }
  if (share.ownerId === userId || share.member) return
  const key = body.data.key
  if (!share.joinByLink || !share.joinKey || !key || !sameKey(key, share.joinKey)) throw notFound()
  const now = Date.now()
  await env.DB.prepare(`insert into board_member (board_id, email, user_id, invited_at, joined_at)
      select ?1, lower(trim(u.email)), ?2, ?3, ?3 from "user" u
      where u.id = ?2 and (select count(*) from board_member m where m.board_id = ?1 and m.email != lower(trim(u.email))) < ?4
    on conflict (board_id, email) do update set user_id = excluded.user_id, joined_at = excluded.joined_at where board_member.user_id is null`)
    .bind(boardId, userId, now, SHARE_LIMITS.members).run()
  if ((await on())?.member) return
  const people = await env.DB.prepare('select count(*) as n from board_member where board_id = ?').bind(boardId).first<{ n: number }>()
  if (people!.n >= SHARE_LIMITS.members) throw new Refusal(413, 'quota', `a board has at most ${SHARE_LIMITS.members} people besides its owner`)
  throw notFound()
}

export function joinRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  const m = /^\/v1\/b\/([^/]+)\/join$/.exec(path)
  if (req.method !== 'POST' || !m) return null
  return handleViewer(req, env, async (viewer) => {
    await join(req, env, viewer.userId, m[1])
    return new Response(null, { status: 204, headers: NO_STORE })
  })
}
