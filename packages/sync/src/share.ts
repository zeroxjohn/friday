import { z } from 'zod'
import { BoardId, BoardShared, Person, Rev } from './protocol'

/**
 * Snapshot links (docs/share.md): a frozen copy of one board, its elements and the files they draw, kept in R2 under
 * s/<id>/ and shown read-only at /s/<id>. The owner makes, updates (freezes again behind the same link), changes and
 * revokes a link; anyone with the link reads it.
 */

/** 12 base62 characters, about 71 random bits: a link cannot be guessed. */
export const SnapshotId = z.string().regex(/^[0-9A-Za-z]{12}$/).brand<'SnapshotId'>()
export type SnapshotId = z.infer<typeof SnapshotId>

/** When the link stops working, epoch ms; null: never. */
export const ExpiresAt = z.number().int().min(0).nullable()

/** One link, as its owner sees it. rev is the board rev it froze; the board has changed when the library's rev is past it. */
export const Snapshot = z.object({
  id: SnapshotId,
  url: z.url(),
  boardId: BoardId,
  title: z.string(),
  rev: Rev,
  frozenAt: z.number().int().min(0),
  expiresAt: ExpiresAt,
  allowImport: z.boolean(),
})
export type Snapshot = z.infer<typeof Snapshot>

/** A board's links, newest first. boardRev: the board's rev in the account's index (null before its first index write). */
export const SnapshotList = z.object({ snapshots: z.array(Snapshot), boardRev: z.number().int().min(0).nullable() })
export type SnapshotList = z.infer<typeof SnapshotList>

export const CreateSnapshot = z.strictObject({ boardId: BoardId, expiresAt: ExpiresAt.optional(), allowImport: z.boolean().optional() })
export type CreateSnapshot = z.infer<typeof CreateSnapshot>

/** refreeze: copy the board as it is now behind the same link. */
export const UpdateSnapshot = z.strictObject({ expiresAt: ExpiresAt.optional(), allowImport: z.boolean().optional(), refreeze: z.literal(true).optional() })
export type UpdateSnapshot = z.infer<typeof UpdateSnapshot>

/**
 * What anyone with the link reads at GET /v1/s/<id>: the elements as JSON strings in draw order, exactly as the board's
 * records hold them, and the files under /v1/s/<id>/f/<name>.
 */
export const PublicSnapshot = z.object({
  id: SnapshotId,
  title: z.string(),
  ownerName: z.string(),
  frozenAt: z.number().int().min(0),
  allowImport: z.boolean(),
  elements: z.array(z.string()),
})
export type PublicSnapshot = z.infer<typeof PublicSnapshot>

// ---------- sharing v2 (docs/share-v2.md) ----------
// Two ways to share a board. A shared board: the people the owner invites by email edit the same board, and so does
// anyone signed in who opens the board link while the owner has "Anyone with the link can join" on. An offline link:
// anyone signed in who has the link gets the board as it is at that moment, as a board of their own.

export const SHARE_LIMITS = {
  /** People on one board, the owner not counted: members and open invites together. */
  members: 20,
  /** Invites one account can send in an hour. */
  invitesPerHour: 30,
} as const

/** An invite's address: trimmed and lower case, so one address is one invite however it was typed. */
export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254)).brand<'Email'>()
export type Email = z.infer<typeof Email>

/** An invite nobody has signed in with yet. The board reaches that person once an account with this email reads its library. */
export const Invite = z.object({ email: z.string(), invitedAt: z.number().int().min(0) })
export type Invite = z.infer<typeof Invite>

/** The key of a board's join link: 22 base62 characters, about 131 random bits, so a join link cannot be guessed. */
export const JoinKey = z.string().regex(/^[0-9A-Za-z]{22}$/).brand<'JoinKey'>()
export type JoinKey = z.infer<typeof JoinKey>

/**
 * Everyone on a board, for the Share card: every /v1/boards/<id>/people route answers with it. A board that is not
 * shared has its owner, two empty lists, joinByLink false and joinUrl null.
 * url: the board link, <api>/b/<board id>. It opens the browser preview for the people on the board.
 * joinByLink: "Anyone with the link can join". On: a signed-in person who opens the join link becomes a member.
 * Off: only the invited emails get in. Turning it off removes nobody.
 * joinUrl: the join link, <api>/b/<board id>#k=<JoinKey>. The key is in the fragment, so it stays out of server logs
 * and Referer headers. Set for the owner while joinByLink is on; null for a member, and while the switch is off.
 */
export const BoardPeople = BoardShared.extend({ invites: z.array(Invite), url: z.url(), joinByLink: z.boolean(), joinUrl: z.url().nullable() })
export type BoardPeople = z.infer<typeof BoardPeople>

/**
 * PUT /v1/boards/<id>/people, owner only. joinByLink: the switch "Anyone with the link can join". resetJoinKey: a new
 * join key, so every join link made before answers 404; nobody on the board is removed. At least one of the two.
 */
export const SetPeople = z
  .strictObject({ joinByLink: z.boolean().optional(), resetJoinKey: z.literal(true).optional() })
  .refine((s) => s.joinByLink !== undefined || s.resetJoinKey !== undefined, 'set joinByLink, resetJoinKey or both')
export type SetPeople = z.infer<typeof SetPeople>

/**
 * POST /v1/b/<id>/join. key: from the join link's fragment. It is needed only to join by the link; an open invite for
 * the caller's verified email, or being on the board already, needs none. A wrong or missing key answers 404.
 */
export const JoinBoard = z.strictObject({ key: JoinKey.optional() })
export type JoinBoard = z.infer<typeof JoinBoard>

/**
 * A board's offline link, as its owner sees it. live: the link gives the board as it is when someone opens it.
 * stored: a link made by friday 0.20.0, which still gives the copy frozen at storedAt until the owner makes it live.
 */
export const ShareLink = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('live'), id: SnapshotId, url: z.url() }),
  z.object({ kind: z.literal('stored'), id: SnapshotId, url: z.url(), storedAt: z.number().int().min(0), expiresAt: ExpiresAt }),
])
export type ShareLink = z.infer<typeof ShareLink>

/** GET, PUT and DELETE /v1/boards/<id>/link answer with it. A board has at most one link. */
export const BoardLink = z.object({ link: ShareLink.nullable() })
export type BoardLink = z.infer<typeof BoardLink>

/** A board's shapes for a view-only page: the elements as JSON strings in draw order, and the names of the files they draw. */
export const BoardView = z.object({ title: z.string(), ownerName: z.string(), rev: Rev, elements: z.array(z.string()), files: z.array(z.string()) })
export type BoardView = z.infer<typeof BoardView>

/** GET /v1/s/<id>, for a signed-in person with the link. The files are under /v1/s/<id>/f/<name>. */
export const LinkView = BoardView.extend({ id: SnapshotId, kind: z.enum(['live', 'stored']) })
export type LinkView = z.infer<typeof LinkView>

/** GET /v1/s/<id>/card, for anyone: what the sign-in card says about a link, and nothing of the board. */
export const LinkCard = z.object({ title: z.string(), ownerName: z.string() })
export type LinkCard = z.infer<typeof LinkCard>

/** GET /v1/b/<id>, for a signed-in person on the board. The files are under /v1/b/<id>/f/<name>. */
export const SharedBoardView = BoardView.extend({ id: BoardId, people: z.array(Person) })
export type SharedBoardView = z.infer<typeof SharedBoardView>
