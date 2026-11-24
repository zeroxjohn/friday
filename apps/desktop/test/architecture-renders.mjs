// Light and dark screenshots of the friday architecture board at the zoom it opens with, plus its layout check
// with the real fonts. Throwaway profile.   node test/architecture-renders.mjs <out-dir> [dpr]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { layoutCheckScript } from './layout-in-page.mjs'

const out = process.argv[2] || '/tmp/friday-architecture', dpr = process.argv[3] || '1'
await mkdir(out, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'friday-arch-renders-'))
const app = await electron.launch({ args: ['--force-device-scale-factor=' + dpr, '.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_USER_DATA: profile } })
try {
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1440, 900); w.center(); w.setIgnoreMouseEvents(true) })
  await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
  await page.evaluate(() => window.__friday.zoomToFit())
  await page.waitForTimeout(600)
  await page.evaluate(await layoutCheckScript())
  const r = await page.evaluate(() => ({ violations: window.__layout.check(window.__friday.scene.elements), zoom: window.__friday.viewport.zoom, n: window.__friday.scene.elements.length }))
  console.log('elements', r.n, 'zoom', r.zoom.toFixed(3), 'violations', r.violations.length)
  for (const v of r.violations) console.log(' ', v.rule, v.what, v.distance ?? '', v.min ? '< ' + v.min : '')
  await page.screenshot({ path: join(out, `light-dpr${dpr}.png`) })
  await page.evaluate(() => window.__friday.setTheme('dark'))
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(out, `dark-dpr${dpr}.png`) })
} finally {
  await app.evaluate(({ app }) => app.quit()).catch(() => {})
  await rm(profile, { recursive: true, force: true })
}
