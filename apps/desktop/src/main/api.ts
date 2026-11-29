import { net } from 'electron'

/** friday's account and sync service (apps/api). FRIDAY_API_URL points a dev or e2e run at a local wrangler dev. */
export const API_URL = process.env.FRIDAY_API_URL || 'https://friday.jxhn.xyz'

/** Every call from main to API_URL goes through Chromium's network stack, not Node's: it follows the system proxy and
 *  uses ECH, so it works on networks that filter TLS by server name, where Node's fetch fails. Call it after app ready. */
export const apiFetch = (input: URL | string, init?: RequestInit) => net.fetch(String(input), init)
