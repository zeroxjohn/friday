import type { FridayDesktop } from '../bridge/types'

declare global {
  /** True in a build made with `--dev-tools` (scripts/build.mjs): the break-ui data toggles and the startup perf run ship only then. */
  const __DEV_TOOLS__: boolean
  interface Window {
    /** Present only inside the desktop shell. */
    fridayDesktop?: FridayDesktop
  }
}

export {}
