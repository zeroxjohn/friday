// Builds the sign-in page's script and copies friday's design tokens and Inter from the desktop app, so the page and
// the app share one source. Wrangler runs this before dev and deploy (wrangler.jsonc "build").
import { copyFileSync, mkdirSync } from 'node:fs'
import { build } from 'esbuild'

const here = (p) => new URL(p, import.meta.url).pathname
const renderer = here('../../../apps/desktop/src/renderer/')
mkdirSync(here('../public/assets'), { recursive: true })
copyFileSync(renderer + 'styles/tokens.css', here('../public/assets/tokens.css'))
copyFileSync(renderer + 'fonts/InterVariable.woff2', here('../public/assets/InterVariable.woff2'))
// the snapshot link viewer (docs/share.md): the canvas's own renderer, built from the desktop app's source
await build({
  entryPoints: { viewer: here('../../desktop/src/viewer/main.ts') },
  outdir: here('../public/viewer'),
  bundle: true, splitting: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', logLevel: 'warning',
  jsx: 'automatic', chunkNames: 'chunks/[name]-[hash]', assetNames: 'assets/[name]-[hash]', publicPath: '/viewer/',
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
})
await build({
  entryPoints: [here('../src/client/desktop.ts')],
  outfile: here('../public/assets/desktop.js'),
  bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', logLevel: 'warning',
})
