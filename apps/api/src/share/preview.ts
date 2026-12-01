import { BoardId, FileName, Rev } from '@friday/sync'
import type { Person, SharedBoardView } from '@friday/sync'
import type { Env } from '../env'
import { handleViewer, NO_STORE, Refusal } from '../sync/http'
import { access, boardFile, boardStub } from './access'
import { readBoard } from './view'

// The browser preview of a shared board, for the people on it (docs/share-v2.md): GET /v1/b/<id> answers
// SharedBoardView and GET /v1/b/<id>/f/<name> a file the board draws. The page itself is /b/<id>: it holds no board
// data, so a signed-out visitor learns nothing from it. Every "no" is the same 404, so no answer says the board exists.

const notFound = () => new Refusal(404, 'not-found', 'not found')

/** The board's owner and the members who signed in, owner first. */
async function people(env: Env, ownerId: string, boardId: BoardId): Promise<Person[]> {
  const { results } = await env.DB.prepare(
    `select u.id, u.name, u.email, u.image from "user" u where u.id = ?1
     union all
     select u.id, u.name, u.email, u.image from board_member m join board_share s on s.board_id = m.board_id join "user" u on u.id = m.user_id
       where m.board_id = ?2 and s.owner_id = ?1 and m.user_id != ?1`,
  ).bind(ownerId, boardId).all<Person>()
  return results.map((p) => ({ id: p.id, name: p.name, email: p.email, image: p.image ?? null }))
}

/** rev: the rev the page has. While the board is still at it: 204, and the board is not read. */
async function view(env: Env, userId: string, raw: string, rev: string | null): Promise<SharedBoardView | Response> {
  const id = BoardId.safeParse(raw)
  if (!id.success) throw notFound()
  const a = await access(env, userId, id.data)
  if (!a) throw notFound()
  const known = rev === null ? null : Rev.safeParse(Number(rev))
  if (known?.success && known.data > 0) {
    const head = await boardStub(env, a, id.data).pull({ userId: a.ownerId, boardId: id.data }, known.data)
    if (head.rev === known.data) return new Response(null, { status: 204, headers: NO_STORE })
  }
  let board: Awaited<ReturnType<typeof readBoard>>
  try {
    board = await readBoard(env, a.ownerId, id.data)
  } catch (e) {
    if (e instanceof Refusal && e.status === 404) throw notFound()
    throw e
  }
  const everyone = await people(env, a.ownerId, id.data)
  return { id: id.data, ...board, rev: Rev.parse(board.rev), ownerName: everyone[0]?.name ?? '', people: everyone }
}

async function file(env: Env, userId: string, rawId: string, rawName: string): Promise<Response> {
  const id = BoardId.safeParse(rawId)
  const name = FileName.safeParse(rawName)
  if (!id.success || !name.success) throw notFound()
  const a = await access(env, userId, id.data)
  const served = a && (await boardFile(env, a.ownerId, id.data, name.data))
  if (!served) throw notFound()
  return served
}

/** The page: the viewer's HTML as it is, titled "friday". A board link carries its join key, so the page sends no referrer. */
async function page(req: Request, env: Env): Promise<Response> {
  const html = await env.ASSETS.fetch(new URL('/viewer/index.html', req.url))
  return new Response(html.body, { headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } })
}

export function previewRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (req.method !== 'GET') return null
  if (/^\/b\/[^/]+\/?$/.test(path)) return page(req, env)
  const board = /^\/v1\/b\/([^/]+)$/.exec(path)
  if (board) return handleViewer(req, env, (v) => view(env, v.userId, board[1], new URL(req.url).searchParams.get('rev')))
  const one = /^\/v1\/b\/([^/]+)\/f\/([^/]+)$/.exec(path)
  if (one) return handleViewer(req, env, (v) => file(env, v.userId, one[1], one[2]))
  return null
}
