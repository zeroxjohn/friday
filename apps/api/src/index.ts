import { createAuth } from './auth'
import { desktopRoute } from './desktop'
import type { Env } from './env'
import { joinRoute } from './share/join'
import { linkRoute } from './share/link'
import { peopleRoute } from './share/people'
import { previewRoute } from './share/preview'
import { shareRoute } from './share/snapshots'
import { liveRoute } from './sync/live'
import { syncRoute } from './sync/routes'

export { BoardDO } from './sync/board'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    if (path === '/api/health') return Response.json({ ok: true })
    const sync = syncRoute(request, env, path) ?? liveRoute(request, env, path)
    if (sync) return sync
    const share = shareRoute(request, env, path) ?? peopleRoute(request, env, path) ?? linkRoute(request, env, path) ?? joinRoute(request, env, path) ?? previewRoute(request, env, path)
    if (share) return share
    const auth = createAuth(env)
    if (path.startsWith('/api/auth/')) return auth.handler(request)
    return (await desktopRoute(request, env, auth, path)) ?? Response.json({ error: 'not found' }, { status: 404 })
  },
} satisfies ExportedHandler<Env>
