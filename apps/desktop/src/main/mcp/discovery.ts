// Where the friday-board server tells outside agents how to reach it. friday writes { url, token, pid } to
// <userData>/board-mcp.json (mode 0600) at launch and removes it on quit; the stdio shim (shim.ts) reads it. No Electron
// here: the shim runs under plain node and must find the same folder app.getPath('userData') gives friday (index.ts).
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DISCOVERY_FILE_NAME = 'board-mcp.json'

export interface Discovery { url: string; token: string; pid: number }

/**
 * friday's userData folder without Electron, as index.ts picks it: FRIDAY_USER_DATA when set, else appData/friday for the
 * packaged app and appData/friday-dev for a dev run.
 */
export function defaultUserDataDir(packaged: boolean, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.FRIDAY_USER_DATA) return env.FRIDAY_USER_DATA
  const appData =
    platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : platform === 'win32' ? (env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
    : (env.XDG_CONFIG_HOME ?? join(homedir(), '.config'))
  return join(appData, packaged ? 'friday' : 'friday-dev')
}

export function parseDiscovery(text: string): Discovery | null {
  try {
    const j = JSON.parse(text) as Partial<Discovery>
    if (typeof j.url !== 'string' || typeof j.token !== 'string' || !j.url || !j.token) return null
    return { url: j.url, token: j.token, pid: Number(j.pid) || 0 }
  } catch {
    return null
  }
}
