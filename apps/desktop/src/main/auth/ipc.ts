import { CHANNELS } from '../../bridge/channels.mjs'
import { any, handle } from '../ipc'
import type { AuthService } from './service'

const A = CHANNELS.auth
const isSessionId = (a: unknown): a is string => typeof a === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(a)

export function registerAuth(auth: () => AuthService) {
  handle(A.status, any, () => auth().status())
  handle(A.signIn, any, () => auth().signIn())
  handle(A.cancel, any, () => { auth().cancel(false); return auth().status() })
  handle(A.signOut, any, () => auth().signOut())
  // no network is a state, not an error: null, and Settings says so in plain words
  handle(A.devices, any, () => auth().devices().catch(() => null))
  handle(A.revoke, isSessionId, (id) => auth().revokeDevice(id))
}
