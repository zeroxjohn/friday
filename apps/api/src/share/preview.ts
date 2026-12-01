import type { Env } from '../env'
import { handleViewer, notBuilt } from '../sync/http'

// The browser preview of a shared board, for the people on it (docs/share-v2.md): GET /v1/b/<id> answers
// SharedBoardView and GET /v1/b/<id>/f/<name> a file the board draws. The page itself is /b/<id>.

export function previewRoute(req: Request, env: Env, path: string): Promise<Response> | null {
  if (req.method !== 'GET' || !/^\/v1\/b\/[^/]+(?:\/f\/[^/]+)?$/.test(path)) return null
  return handleViewer(req, env, async () => notBuilt())
}
