// zod's fast path compiles validators with Function(); the page's CSP forbids eval, so it runs without it. Imported first
// (main.tsx), before any schema is built or used.
import { config } from 'zod'

config({ jitless: true })
