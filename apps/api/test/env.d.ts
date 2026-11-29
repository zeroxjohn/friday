import type { D1Migration } from 'cloudflare:test'
import type { Env as FridayEnv } from '../src/env'

declare global {
  namespace Cloudflare {
    interface Env extends FridayEnv {
      TEST_MIGRATIONS: D1Migration[]
    }
  }
}
