import { createServer } from 'node:http'

const DONE = '<!doctype html><meta charset="utf-8"><title>friday</title><body style="font:14px system-ui;padding:40px">You are signed in. Go back to friday; you can close this tab.</body>'

/** Dev builds only: friday:// may open another copy of friday (an installed one), so the browser comes back to a
 *  one-shot server on 127.0.0.1 instead (RFC 8252). It closes after the first callback or after ttlMs. */
export async function startLoopback(onUrl: (url: string) => void, ttlMs: number): Promise<{ redirectUri: string; close(): void }> {
  const server = createServer((req, res) => {
    if (!req.url?.startsWith('/callback')) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(DONE)
    close()
    onUrl(origin + req.url)
  })
  const timer = setTimeout(() => close(), ttlMs)
  timer.unref()
  const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections() }
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  return { redirectUri: origin + '/callback', close }
}
