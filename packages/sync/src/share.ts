import { z } from 'zod'
import { BoardId, Rev } from './protocol'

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
