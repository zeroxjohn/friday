import type { Env } from '../env'
import { handle, notBuilt } from '../sync/http'

// A board's offline link, for its owner (docs/share-v2.md): GET, PUT and DELETE /v1/boards/<id>/link, each answering
// BoardLink. PUT makes the link, or makes a friday 0.20.0 link live, or returns the link that is there.

export function linkRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (!/^\/v1\/boards\/[^/]+\/link$/.test(path)) return null
  return handle(req, env, async () => notBuilt())
}
