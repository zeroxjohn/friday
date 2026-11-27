// The page notebook outputs with scripts run in (plotly, matplotlib animations, pandas Styler tables; renderer
// Outputs.tsx OutputFrame). friday-nbframe://output/ serves one small page; the card loads it in an iframe sandboxed to
// scripts only, so it has an opaque origin and reaches neither friday's page nor its bridge, and sends it the output's
// HTML by message. The page writes the HTML into itself and reports its height back. Its own policy lets the HTML run
// inline scripts and load libraries over https (plotly.js from its CDN), as a Jupyter notebook would.
import { session } from 'electron'

export const FRAME_SCHEME = 'friday-nbframe'

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https: blob:",
  "style-src 'unsafe-inline' https:",
  'img-src data: blob: https:',
  'media-src data: blob:',
  'font-src data: https:',
  'connect-src https:',
  'worker-src blob:',
].join('; ')

/** Reports the content's height to the card whenever it changes (a plot that draws late, an animation's controls). */
function reportSize() {
  let last = 0
  const post = () => {
    const h = Math.ceil(document.documentElement.getBoundingClientRect().height)
    if (h === last) return
    last = h
    parent.postMessage({ type: 'friday-frame-size', height: h }, '*')
  }
  new ResizeObserver(post).observe(document.documentElement)
  addEventListener('load', post)
  post()
}

export const FRAME_PAGE = `<!doctype html><meta charset="utf-8"><script>
let written = false
addEventListener('message', (e) => {
  if (written || e.source !== parent || !e.data || e.data.type !== 'friday-frame-html' || typeof e.data.html !== 'string') return
  written = true
  document.open()
  const font = String(e.data.font || 'system-ui').replace(/[<>{};]/g, ''), size = String(e.data.size || '12px').replace(/[<>{};]/g, '')
  document.write('<!doctype html><meta charset="utf-8"><style>html, body { margin: 0; } body { overflow: hidden; font-family: ' + font + '; font-size: ' + size + '; }</style>' + e.data.html + '<script>(' + ${JSON.stringify(String(reportSize))} + ')()<\\/script>')
  document.close()
})
</script>`

/** Before a window loads: the scheme on friday's sessions. */
export function registerNotebookFrames(partitions: string[]) {
  for (const p of partitions) {
    session.fromPartition(p).protocol.handle(FRAME_SCHEME, () => new Response(FRAME_PAGE, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    }))
  }
}
