import type { Env } from '../env'
import { handle, notBuilt } from '../sync/http'

// The people of a shared board (docs/share-v2.md): GET /v1/boards/<id>/people; PUT /v1/boards/<id>/people with
// SetPeople, the switch "Anyone with the link can join"; PUT and DELETE /v1/boards/<id>/people/<email>, an invite and
// a removal; and DELETE /v1/boards/<id>/people/me to leave. Each answers BoardPeople, leave 204.

export function peopleRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (!/^\/v1\/boards\/[^/]+\/people(?:\/[^/]+)?$/.test(path)) return null
  return handle(req, env, async () => notBuilt())
}
