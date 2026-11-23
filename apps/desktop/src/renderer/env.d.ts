import type { FridayDesktop } from '../bridge/types'

declare global {
  interface Window {
    /** Present only inside the desktop shell. */
    fridayDesktop?: FridayDesktop
  }
}

export {}
