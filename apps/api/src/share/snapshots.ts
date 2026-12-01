import { BoardId, CreateSnapshot, decodeElement, ELEMENT_KIND, encodeElement, FileName, fileKind, Rev, SnapshotId, UpdateSnapshot } from '@friday/sync'
import type { LinkCard, LinkView, PullResponse, Snapshot, SnapshotList, StoredRecord } from '@friday/sync'
import type { Env } from '../env'
import type { AuthedUser } from '../session'
import { served } from '../sync/files'
import { handle, handleViewer, issues, NO_STORE, readJson, Refusal } from '../sync/http'
import { boardFile } from './access'
import { readBoard } from './view'

// Offline links (docs/share-v2.md section 3) and the friday 0.20.0 owner routes (docs/share.md), which old apps still
// call. Those freeze a board into s/<id>/ in R2 (a stored link, live = 0); a link made by link.ts reads the board when it
// is opened (live = 1). D1's snapshot row is what makes a link work: deleting the row first stops it at once, then the objects.

/** The frozen copy, at s/<id>/scene.json. files: the names under s/<id>/f/ the elements draw. */
interface Frozen { title: string; rev: number; frozenAt: number; elements: string[]; files: string[] }
interface Row { id: string; board_id: string; title: string; rev: number; frozen_at: number; expires_at: number | null; allow_import: number }

const BODY_BYTES = 1024
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const ROW = 'select id, board_id, title, rev, frozen_at, expires_at, allow_import from snapshot'
const sceneKey = (id: string) => `s/${id}/scene.json`
const fileKey = (id: string, name: string) => `s/${id}/f/${name}`

/** 12 characters from 62, each byte taken only below 248 so every character is equally likely. */
export function newId() {
  let id = ''
  while (id.length < 12) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && id.length < 12) id += ALPHABET[b % 62]
  return id
}

const toSnapshot = (env: Env, r: Row): Snapshot => ({
  id: r.id as SnapshotId,
  url: new URL('/s/' + r.id, env.BASE_URL).href,
  boardId: r.board_id as BoardId,
  title: r.title,
  rev: r.rev as Rev,
  frozenAt: r.frozen_at,
  expiresAt: r.expires_at,
  allowImport: !!r.allow_import,
})

async function body<T>(req: Request, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }) {
  const parsed = schema.safeParse(await readJson(req, BODY_BYTES, 'a snapshot body'))
  if (!parsed.success) throw new Refusal(400, 'bad-request', issues(parsed.error))
  return parsed.data
}

function expiry(at: number | null | undefined, now: number) {
  if (at != null && at <= now) throw new Refusal(400, 'bad-request', 'expiresAt is in the past')
  return at ?? null
}

/** Freezes the board into s/<id>/: the files first (a name already there is the same bytes), then the scene, then drops files it no longer draws. */
async function freeze(env: Env, userId: string, boardId: BoardId, id: string) {
  const board = await readBoard(env, userId, boardId)
  // the copy takes the owner's files; a file only a member has is left out, so the copy never names a missing object
  const files: string[] = []
  for (const name of board.files) {
    if (!(await env.FILES.head(fileKey(id, name)))) {
      const src = await env.FILES.get(`u/${userId}/f/${name}`)
      if (!src) continue
      await env.FILES.put(fileKey(id, name), src.body.pipeThrough(new FixedLengthStream(src.size)), { httpMetadata: { contentType: fileKind(name as FileName).contentType } })
    }
    files.push(name)
  }
  const frozen: Frozen = { ...board, files, frozenAt: Date.now() }
  await env.FILES.put(sceneKey(id), JSON.stringify(frozen), { httpMetadata: { contentType: 'application/json' } })
  const keep = new Set(files.map((n) => fileKey(id, n)))
  await removeObjects(env, `s/${id}/f/`, (k) => !keep.has(k))
  return frozen
}

export async function removeObjects(env: Env, prefix: string, drop: (key: string) => boolean = () => true) {
  for (let cursor: string | undefined; ;) {
    const page = await env.FILES.list({ prefix, cursor })
    const keys = page.objects.map((o) => o.key).filter(drop)
    if (keys.length) await env.FILES.delete(keys)
    if (!page.truncated) return
    cursor = page.cursor
  }
}

/** The row goes first: from then on the link answers 404, even while the objects are still being deleted. */
async function remove(env: Env, id: string) {
  await env.DB.prepare('delete from snapshot where id = ?').bind(id).run()
  await removeObjects(env, `s/${id}/`)
}

async function owned(env: Env, user: AuthedUser, raw: string) {
  const id = SnapshotId.safeParse(raw)
  const row = id.success ? await env.DB.prepare(ROW + ' where id = ? and user_id = ?').bind(id.data, user.userId).first<Row>() : null
  if (!row) throw new Refusal(404, 'not-found', 'no snapshot link with this id')
  return row
}

async function create(req: Request, env: Env, user: AuthedUser): Promise<Response> {
  const b = await body(req, CreateSnapshot)
  const now = Date.now()
  const expiresAt = expiry(b.expiresAt, now)
  const id = newId()
  const frozen = await freeze(env, user.userId, b.boardId, id)
  const row: Row = { id, board_id: b.boardId, title: frozen.title, rev: frozen.rev, frozen_at: frozen.frozenAt, expires_at: expiresAt, allow_import: b.allowImport === false ? 0 : 1 }
  await env.DB.prepare('insert into snapshot (id, user_id, board_id, title, rev, frozen_at, expires_at, allow_import, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, user.userId, row.board_id, row.title, row.rev, row.frozen_at, row.expires_at, row.allow_import, now).run()
  return Response.json(toSnapshot(env, row), { status: 201, headers: NO_STORE })
}

/** The board's links and the board's rev in the account's index: past a link's rev means the board changed since. */
async function list(req: Request, env: Env, user: AuthedUser): Promise<SnapshotList> {
  const board = BoardId.safeParse(new URL(req.url).searchParams.get('board'))
  if (!board.success) throw new Refusal(400, 'bad-request', 'board must be a board id')
  const [{ results }, index] = await Promise.all([
    env.DB.prepare(ROW + ' where user_id = ? and board_id = ? order by created_at desc').bind(user.userId, board.data).all<Row>(),
    env.DB.prepare('select rev from board where user_id = ? and id = ?').bind(user.userId, board.data).first<{ rev: number }>(),
  ])
  return { snapshots: results.map((r) => toSnapshot(env, r)), boardRev: index?.rev ?? null }
}

async function update(req: Request, env: Env, user: AuthedUser, raw: string): Promise<Snapshot> {
  const row = await owned(env, user, raw)
  const b = await body(req, UpdateSnapshot)
  const next = { ...row }
  if (b.expiresAt !== undefined) next.expires_at = expiry(b.expiresAt, Date.now())
  if (b.allowImport !== undefined) next.allow_import = b.allowImport ? 1 : 0
  if (b.refreeze) {
    const frozen = await freeze(env, user.userId, row.board_id as BoardId, row.id)
    Object.assign(next, { title: frozen.title, rev: frozen.rev, frozen_at: frozen.frozenAt })
  }
  await env.DB.prepare('update snapshot set title = ?, rev = ?, frozen_at = ?, expires_at = ?, allow_import = ? where id = ?')
    .bind(next.title, next.rev, next.frozen_at, next.expires_at, next.allow_import, row.id).run()
  return toSnapshot(env, next)
}

async function revoke(env: Env, user: AuthedUser, raw: string) {
  await remove(env, (await owned(env, user, raw)).id)
  return new Response(null, { status: 204, headers: NO_STORE })
}

// ---------- readers: a signed-in person with the link (docs/share-v2.md section 3) ----------
// A live link reads the board's Durable Object and the files at the moment it is opened. A stored link (friday 0.20.0)
// gives its frozen copy. Only the card says anything to a reader who is signed out.

interface LinkRow extends Row { user_id: string; live: number; owner: string }

const fail = (status: number, message: string) => Response.json({ error: { code: 'not-found', message } }, { status, headers: NO_STORE })
const gone = () => new Refusal(404, 'not-found', 'This link was revoked, or never existed.')

/** The link's row: 404 for no link, 410 for an expired stored one (deleted here). */
async function linkRow(env: Env, raw: string): Promise<LinkRow> {
  const id = SnapshotId.safeParse(raw)
  const row = id.success
    ? await env.DB.prepare('select s.id, s.user_id, s.board_id, s.title, s.rev, s.frozen_at, s.expires_at, s.allow_import, s.live, u.name as owner from snapshot s join "user" u on u.id = s.user_id where s.id = ?')
      .bind(id.data).first<LinkRow>()
    : null
  if (!row) throw gone()
  if (row.expires_at !== null && row.expires_at <= Date.now()) {
    await remove(env, row.id)
    throw new Refusal(410, 'not-found', 'This link has expired.')
  }
  return row
}

/** For anyone: the title and the owner's name, and nothing of the board. */
async function card(env: Env, raw: string): Promise<Response> {
  try {
    const row = await linkRow(env, raw)
    return Response.json({ title: row.title, ownerName: row.owner } satisfies LinkCard, { headers: NO_STORE })
  } catch (e) {
    if (e instanceof Refusal) return fail(e.status, e.message)
    throw e
  }
}

/** A live link keeps its row's title current, so the card and the page title follow the board. */
async function view(env: Env, raw: string): Promise<LinkView> {
  const row = await linkRow(env, raw)
  const base = { id: row.id as SnapshotId, ownerName: row.owner }
  if (row.live) {
    const board = await readBoard(env, row.user_id, row.board_id as BoardId)
    if (board.title !== row.title) await env.DB.prepare('update snapshot set title = ?, rev = ? where id = ?').bind(board.title, board.rev, row.id).run()
    return { ...base, kind: 'live', title: board.title, rev: board.rev as Rev, elements: board.elements, files: board.files }
  }
  const object = await env.FILES.get(sceneKey(row.id))
  if (!object) throw gone()
  const frozen = await object.json<Frozen>()
  return { ...base, kind: 'stored', title: frozen.title, rev: frozen.rev as Rev, elements: frozen.elements, files: frozen.files }
}

/** A file the board draws now (live), or one of the stored copy. */
async function file(env: Env, raw: string, name: string): Promise<Response> {
  const row = await linkRow(env, raw)
  const parsed = FileName.safeParse(name)
  const missing = new Refusal(404, 'not-found', 'no file with this name on this board')
  if (!parsed.success) throw missing
  if (row.live) {
    const live = await boardFile(env, row.user_id, row.board_id as BoardId, parsed.data)
    if (!live) throw missing
    return live
  }
  const object = await env.FILES.get(fileKey(row.id, parsed.data))
  if (!object) throw missing
  return served(parsed.data, object)
}

/** A notebook card's path on the owner's Mac stays there, as in readBoard. */
function withoutPath(r: StoredRecord): StoredRecord {
  if (r.kind !== ELEMENT_KIND || r.deleted) return r
  const d = decodeElement(r.data)
  const e = d && (JSON.parse(d.el) as Record<string, unknown>)
  if (!d || !e || e.type !== 'notebook' || e.path === undefined) return r
  delete e.path
  return { ...r, data: encodeElement({ z: d.z, el: JSON.stringify(e) }) }
}

/** Every record of the board, chat included, for the app to open its copy. Who pushed each version stays out. A live link only. */
async function pull(req: Request, env: Env, raw: string): Promise<PullResponse> {
  const row = await linkRow(env, raw)
  if (!row.live) throw new Refusal(404, 'not-found', 'this link has a stored copy and no records')
  const after = Rev.safeParse(Number(new URL(req.url).searchParams.get('after') ?? 0))
  if (!after.success) throw new Refusal(400, 'bad-request', 'after must be a rev')
  const boardId = row.board_id as BoardId
  const page = await env.BOARD.getByName(`${row.user_id}/${boardId}`).pull({ userId: row.user_id, boardId }, after.data)
  return { ...page, records: page.records.map((r) => withoutPath({ kind: r.kind, id: r.id, rev: r.rev, deleted: r.deleted, data: r.data })) }
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The viewer's page (built by apps/desktop/scripts/build-viewer.mjs into public/viewer), titled with the board's name for link previews. */
async function viewerPage(req: Request, env: Env, raw: string): Promise<Response> {
  const page = await env.ASSETS.fetch(new URL('/viewer/index.html', req.url))
  const id = SnapshotId.safeParse(raw)
  const row = id.success ? await env.DB.prepare('select title, expires_at from snapshot where id = ?').bind(id.data).first<{ title: string; expires_at: number | null }>() : null
  const title = row && (row.expires_at === null || row.expires_at > Date.now()) ? row.title + ' · friday' : 'friday'
  const html = (await page.text()).replace(/<title>[^<]*<\/title>/, `<title>${escape(title)}</title><meta property="og:title" content="${escape(title)}">`)
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } })
}

export function shareRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (path === '/v1/snapshots') {
    if (req.method === 'POST') return handle(req, env, (user) => create(req, env, user))
    if (req.method === 'GET') return handle(req, env, (user) => list(req, env, user))
  }
  const own = /^\/v1\/snapshots\/([^/]+)$/.exec(path)
  if (own && req.method === 'PATCH') return handle(req, env, (user) => update(req, env, user, own[1]))
  if (own && req.method === 'DELETE') return handle(req, env, (user) => revoke(env, user, own[1]))
  if (req.method !== 'GET') return null
  const read = /^\/v1\/s\/([^/]+)(?:\/(card|pull)|\/f\/([^/]+))?$/.exec(path)
  if (read?.[2] === 'card') return card(env, read[1])
  if (read?.[2] === 'pull') return handleViewer(req, env, () => pull(req, env, read[1]))
  if (read?.[3]) return handleViewer(req, env, () => file(env, read[1], read[3]))
  if (read) return handleViewer(req, env, () => view(env, read[1]))
  const page = /^\/s\/([^/]+)\/?$/.exec(path)
  if (page) return viewerPage(req, env, page[1])
  return null
}
