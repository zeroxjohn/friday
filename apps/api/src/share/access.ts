import type { BoardId, BoardRole, FileName } from '@friday/sync'
import type { Env } from '../env'
import { served } from '../sync/files'

// Who may reach a board (docs/share-v2.md). There is one Durable Object per board, named <owner>/<board>. A board that
// nobody shared has no row in board_share, and its owner is whoever asks, as before sharing existed.

/**
 * The board's owner, and what the caller is on the board. viewer: got on by the board link while "Anyone can edit" is
 * off; reads the board and cannot change it.
 */
export interface Access { ownerId: string; role: BoardRole }

/**
 * What this account is on this board, in one D1 read. null: the board is shared and this account is not on it; answer
 * 404, so the answer does not say the board exists. An open invite (no account yet) is not access.
 */
export async function access(env: Env, userId: string, boardId: BoardId): Promise<Access | null> {
  const share = await env.DB.prepare(`select s.owner_id as ownerId, s.join_by_link as anyoneEdits, m.via_link as viaLink
    from board_share s left join board_member m on m.board_id = s.board_id and m.user_id = ?2 where s.board_id = ?1`,
  ).bind(boardId, userId).first<{ ownerId: string; anyoneEdits: number; viaLink: number | null }>()
  if (!share || share.ownerId === userId) return { ownerId: userId, role: 'owner' }
  if (share.viaLink === null) return null
  return { ownerId: share.ownerId, role: share.viaLink && !share.anyoneEdits ? 'viewer' : 'member' }
}

/** The board's Durable Object, for a caller access() let in. */
export const boardStub = (env: Env, a: Access, boardId: BoardId) => env.BOARD.getByName(`${a.ownerId}/${boardId}`)

/**
 * One file of a board, for a reader that access() let in or that holds the board's live link. It is served only while
 * the board draws it (BoardDO.draws), from the space of the owner or of a member who has it: files stay per person
 * (docs/sync.md 2.6), and nothing is copied. null: the board does not draw this file, or nobody on the board has it.
 */
export async function boardFile(env: Env, ownerId: string, boardId: BoardId, name: FileName): Promise<Response | null> {
  if (!(await env.BOARD.getByName(`${ownerId}/${boardId}`).draws({ userId: ownerId, boardId }, name.slice(0, 64)))) return null
  const holder = await env.DB.prepare(
    `select f.user_id as userId from file f where f.name = ?1 and (f.user_id = ?2 or f.user_id in (
      select m.user_id from board_member m join board_share s on s.board_id = m.board_id where m.board_id = ?3 and s.owner_id = ?2
    )) order by f.user_id = ?2 desc limit 1`,
  ).bind(name, ownerId, boardId).first<{ userId: string }>()
  const object = holder && (await env.FILES.get(`u/${holder.userId}/f/${name}`))
  return object ? served(name, object) : null
}
