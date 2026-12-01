import { z } from 'zod'

/**
 * friday's sync wire protocol, version 1 (docs/sync.md). One Durable Object per board is the cloud copy. Everything
 * in it is a record: a compare-and-set register named by (kind, id). A device pushes ops, each against the server
 * revision its edit was made on, and pulls every record newer than its cursor.
 * Every shape here is a zod schema and its type is inferred from it. Both sides parse what they receive.
 */
export const PROTOCOL = 1
/** Every request carries the client's protocol here. An older client than the server accepts gets upgrade-required. */
export const PROTOCOL_HEADER = 'x-friday-protocol'

/** The limits both sides use: the client never builds a push the server would refuse. */
export const LIMITS = {
  /** One record's data, in UTF-16 code units. A Durable Object's SQLite refuses a row over 2 MB. */
  dataLength: 1024 * 1024,
  /** A push request's JSON body, in bytes. */
  pushBytes: 4 * 1024 * 1024,
  pushOps: 5000,
  /** A pull page stops at the first whole revision that takes it past this much data. */
  pullPageLength: 2 * 1024 * 1024,
  /**
   * One file, in bytes: the desktop's own cap on an import (MAX_IMAGE_BYTES in apps/desktop/src/shared/images.ts,
   * MAX_DOC_BYTES in docs.ts), so every file friday can import syncs. A file over 100 MB goes to a presigned R2 url: Cloudflare
   * refuses a Worker request body that large on a Free or Pro zone (docs/sync.md 2.6).
   */
  fileBytes: 200 * 1024 * 1024,
  /** The free plan's storage per user: the sum of the sizes of the user's files. */
  quotaBytes: 5 * 1024 * 1024 * 1024,
  /** Names in one files check. */
  checkNames: 1000,
} as const

export const UserId = z.string().min(1).max(64).brand<'UserId'>()
export type UserId = z.infer<typeof UserId>
export const DeviceId = z.string().regex(/^[A-Za-z0-9-]{8,64}$/).brand<'DeviceId'>()
export type DeviceId = z.infer<typeof DeviceId>
/** newBoardId() in the desktop app: base36 time and 40 random bits. */
export const BoardId = z.string().regex(/^[0-9a-z]{1,40}$/).brand<'BoardId'>()
export type BoardId = z.infer<typeof BoardId>
/** One per push. A push sent again with the same id gets the first answer and writes nothing. */
export const CommandId = z.string().regex(/^[A-Za-z0-9-]{8,64}$/).brand<'CommandId'>()
export type CommandId = z.infer<typeof CommandId>
/** A board revision on the server. 0: before the first push, and the base of a record the server never had. */
export const Rev = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).brand<'Rev'>()
export type Rev = z.infer<typeof Rev>
/** Minted once when a board's Durable Object is made. A different one means the cloud copy was replaced. */
export const Epoch = z.string().min(8).max(64).brand<'Epoch'>()
export type Epoch = z.infer<typeof Epoch>

/** What a record is. The server treats every kind the same; a device skips kinds it does not know. */
export const Kind = z.string().regex(/^[a-z_]{1,32}$/)
export const RecordId = z.string().min(1).max(128)
/** Opaque to the server: it stores and returns the string and never parses it (BOARD_KIND's records excepted). */
const Data = z.string().max(LIMITS.dataLength)

/**
 * A record as the server has it. A deleted one stays as a tombstone, so a delete is pulled like any change.
 * by: the account that pushed this version, stamped by the server from the access token (a client never sends it).
 * Absent on a version stored before the server kept it.
 */
export const StoredRecord = z.object({ kind: Kind, id: RecordId, rev: Rev, deleted: z.boolean(), data: Data, by: UserId.optional() })
export type StoredRecord = z.infer<typeof StoredRecord>

/**
 * One edit: the record's whole new state. base is the server revision of the version the edit was made on. The
 * server applies it only when the stored record did not change after base; the first push to arrive wins.
 */
export const Op = z.object({ kind: Kind, id: RecordId, base: Rev, deleted: z.boolean(), data: Data })
export type Op = z.infer<typeof Op>

/** The device is not in the body: the Worker takes it from the access token, so the two can never disagree. */
export const PushRequest = z.object({ commandId: CommandId, ops: z.array(Op).min(1).max(LIMITS.pushOps) })
export type PushRequest = z.infer<typeof PushRequest>

const Ref = z.object({ kind: Kind, id: RecordId })
/**
 * prev and rev: the board before and after this push (equal when nothing was applied). refused: the stored version
 * of every record whose op lost.
 */
export const PushResponse = z.object({ epoch: Epoch, prev: Rev, rev: Rev, applied: z.array(Ref), refused: z.array(StoredRecord) })
export type PushResponse = z.infer<typeof PushResponse>

/** Every record newer than the cursor, whole revisions only. next is the cursor to send next; more: call again. */
export const PullResponse = z.object({ epoch: Epoch, rev: Rev, next: Rev, more: z.boolean(), records: z.array(StoredRecord) })
export type PullResponse = z.infer<typeof PullResponse>

/** An account, as the other people on a shared board see it. */
export const Person = z.object({ id: UserId, name: z.string(), email: z.string(), image: z.string().nullable() })
export type Person = z.infer<typeof Person>
/** What the caller is on a shared board. The owner and members edit, a viewer (on by the board link while "Anyone can edit" is off) reads; only the owner invites, removes and trashes. */
export const BoardRole = z.enum(['owner', 'member', 'viewer'])
export type BoardRole = z.infer<typeof BoardRole>
/** The people of a shared board (docs/share-v2.md): the caller's role, the owner, and the members who signed in. */
export const BoardShared = z.object({ role: BoardRole, owner: Person, members: z.array(Person) })
export type BoardShared = z.infer<typeof BoardShared>

/**
 * One row of the account's board index. A device compares rev with its cursor to see which boards to pull.
 * shared: set when the board is shared, for its owner and for each member; absent on a board only its owner has.
 */
export const LibraryBoard = z.object({
  id: BoardId,
  rev: Rev,
  title: z.string(),
  createdAt: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  deletedAt: z.number().int().min(0).nullable(),
  shared: BoardShared.optional(),
})
export type LibraryBoard = z.infer<typeof LibraryBoard>
export const LibraryResponse = z.object({ userId: UserId, boards: z.array(LibraryBoard) })
export type LibraryResponse = z.infer<typeof LibraryResponse>

/** forbidden: the caller is on the board but may not do this (a member's invite, remove or trash). rate-limited: try later. */
export const SyncErrorCode = z.enum(['unauthorized', 'upgrade-required', 'bad-request', 'too-large', 'quota', 'not-found', 'forbidden', 'rate-limited'])
export type SyncErrorCode = z.infer<typeof SyncErrorCode>
export const SyncError = z.object({ error: z.object({ code: SyncErrorCode, message: z.string() }) })
export type SyncError = z.infer<typeof SyncError>
