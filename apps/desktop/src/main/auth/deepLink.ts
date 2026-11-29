/** friday://auth?code=…&state=…, the browser's way back to the app after sign-in, or the same query on a dev build's
 *  loopback callback. Anything else is not a sign-in callback. */
export function parseAuthCallback(url: string): { code: string; state: string } | null {
  let u: URL
  try { u = new URL(url) } catch { return null }
  const scheme = u.protocol === 'friday:' && u.host === 'auth' && (u.pathname === '' || u.pathname === '/')
  const loopback = u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.pathname === '/callback'
  if (!scheme && !loopback) return null
  const code = u.searchParams.get('code')
  const state = u.searchParams.get('state')
  return code && state ? { code, state } : null
}

/** Windows and Linux hand a friday:// link to the app as a command-line argument (cold start or second-instance). */
export const findDeepLink = (argv: readonly string[]) => argv.find((a) => a.startsWith('friday://')) ?? null
