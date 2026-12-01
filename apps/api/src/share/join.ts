import type { Env } from '../env'
import { handleViewer, notBuilt } from '../sync/http'

// Getting on a shared board from its link (docs/share-v2.md): POST /v1/b/<id>/join, from the page at /b/<id> with the
// browser's session, or from the app with its token. The caller gets on the board when an open invite has the caller's
// verified email, or when the board's owner turned on "Anyone with the link can join". The answer is 204 then, and for
// a person who is on the board already. For anyone else it is 404, as for a board that does not exist.

export function joinRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (req.method !== 'POST' || !/^\/v1\/b\/[^/]+\/join$/.test(path)) return null
  return handleViewer(req, env, async () => notBuilt())
}
