// The seed layout check, bundled for the page, so it measures text with the fonts the app renders.
// Used by boards-e2e.mjs and architecture-renders.mjs: await page.evaluate(await layoutCheckScript()) (the page's CSP blocks a script tag),
// then window.__layout.check(elements) in the page.
import { build } from 'esbuild'

export async function layoutCheckScript() {
  const r = await build({
    stdin: {
      contents: `import { checkLayout } from './src/renderer/boards/seeds/layoutCheck'
import { buildArchitecture } from './src/renderer/boards/seeds/architecture'
import { measureText } from './src/renderer/canvas/shapes'
window.__layout = { check: (els) => checkLayout(els, measureText), build: () => buildArchitecture(measureText) }`,
      resolveDir: process.cwd(), loader: 'ts',
    },
    bundle: true, format: 'iife', write: false, platform: 'browser', logLevel: 'silent',
  })
  return r.outputFiles[0].text
}
