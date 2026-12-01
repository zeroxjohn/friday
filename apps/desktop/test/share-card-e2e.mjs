// The Share card, the Shared section and the people in the top bar (docs/share-v2.md, ui/ShareDialog.tsx), against the
// fake share bridge of the dev toggle (renderer/dev/share.ts): nothing reaches friday-api. Screenshots in light and dark.
// node test/share-card-e2e.mjs [shots-dir]
import { _electron as electron } from 'playwright-core'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const out = process.argv[2] || join(homedir(), '.capy/work/share-card')
await mkdir(out, { recursive: true })
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }

const profile = await mkdtemp(join(tmpdir(), 'friday-share-card-'))
const errors = []
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, FRIDAY_E2E: '1', FRIDAY_BREAKUI: '1', FRIDAY_USER_DATA: profile } })
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setSize(1280, 800); w.center() })
await page.waitForFunction(() => window.__friday && window.__fridayBoards?.ready())
const ed = (fn, arg) => page.evaluate(fn, arg)
const calls = (name) => ed((n) => window.__fridayFakeShare.calls.filter((c) => c.name === n).map((c) => c.arg), name)
const card = '.share-card[data-open]'
const people = () => ed(() => [...document.querySelectorAll('.share-person')].map((r) => r.querySelector('.share-tx')?.textContent))
const shot = async (name) => {
  for (const theme of ['light', 'dark']) {
    await ed((t) => window.__friday.setTheme(t), theme)
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(out, name + '-' + theme + '.png') })
  }
  await ed(() => window.__friday.setTheme('light'))
}
const openCard = async () => {
  if (!(await page.$(card))) await page.click('.ap-toggles .fd-mt-tool[aria-label="Share"]')
  await page.waitForSelector(card + ' .share-board-link', { timeout: 5000 })
  await page.waitForTimeout(400)
}
const closeCard = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(400) }
const select = async (title) => { await page.locator('.board-row', { has: page.locator('.board-title', { hasText: title }) }).first().click(); await page.waitForTimeout(200) }

await page.click('.dev-toggle button:text("Demo data")')
await page.waitForSelector('[data-section="shared"] .board-row')
check('the Shared section lists the three shared boards', (await ed(() => document.querySelectorAll('[data-section="shared"] .board-row').length)) === 3)
check('Shared is on top, then No project, then the projects', (await ed(() => [...document.querySelectorAll('.sb-list > .sb-section, .sb-list > .proj-group')].map((g) => g.dataset.section ?? 'project').join())) === 'shared,loose,project,project', await ed(() => [...document.querySelectorAll('.sb-list > .sb-section, .sb-list > .proj-group')].map((g) => g.dataset.section ?? 'project').join()))
check('a shared board is not in the main list too', (await ed(() => [...document.querySelectorAll('.board-row')].filter((r) => r.dataset.id === 'fxs0').length)) === 1)
check('the top bar shows the open board\'s people, with a ring for those here', (await ed(() => [document.querySelectorAll('.top-people .avatar').length, document.querySelectorAll('.top-people .avatar[data-here]').length].join())) === '2,2')
await shot('01-sidebar-shared-open')

// folded: the header shows the people you share with, once each
await page.click('[data-section="shared"] .sb-section-toggle')
await page.waitForTimeout(200)
check('folded, the Shared header shows the people, once each', (await ed(() => document.querySelector('[data-section="shared"] .avatar-stack')?.getAttribute('aria-label'))) === 'Maya Chen, Leo Park, Sam Ortiz', await ed(() => document.querySelector('[data-section="shared"] .avatar-stack')?.getAttribute('aria-label')))
await shot('02-sidebar-shared-folded')
await page.click('[data-section="shared"] .sb-section-toggle')

// the owner's card
await select('friday architecture')
await openCard()
check('owner: John · Owner, Maya on the board now, Leo invited', JSON.stringify(await people()) === JSON.stringify(['John Nguyen (you)', 'Maya ChenOn the board now', 'leo@lumen.coInvited · not joined yet']), JSON.stringify(await people()))
await page.hover('.share-person:nth-child(2)')
await shot('03-card-owner')

await page.fill('.share-email', 'sam@example.com')
await page.click('.share-invite button[type=submit]')
await page.waitForFunction(() => document.querySelectorAll('.share-person').length === 4)
check('Invite adds a row', (await people()).at(-1) === 'sam@example.comInvited · not joined yet')
await page.hover('.share-person:last-child')
await page.click('.share-person:last-child .share-remove')
await page.waitForFunction(() => document.querySelectorAll('.share-person').length === 3)
check('Remove takes the row away', !(await people()).some((t) => t.startsWith('sam@')))

await page.click('.share-switch')
await page.waitForTimeout(300)
check('the switch calls setJoinByLink', JSON.stringify(await calls('setJoinByLink')) === JSON.stringify([{ boardId: 'fxs0', on: true }]))
check('with the switch on, the owner gets Reset link', !!(await page.$('.share-board-link button:text("Reset link")')))
await page.click('.share-board-link button:text("Copy board link")')
check('Copy board link copies the join link while the switch is on', /\/b\/fxs0#k=/.test(await ed(() => navigator.clipboard.readText())), await ed(() => navigator.clipboard.readText()))
await page.click('.share-board-link button:text("Reset link")')
check('Reset link is armed on the first press', (await calls('resetBoardLink')).length === 0 && !!(await page.$('button:text("Reset link?")')))
await page.click('.share-board-link button:text("Reset link?")')
await page.waitForTimeout(300)
check('the second press resets the join link', (await calls('resetBoardLink')).length === 1)

await page.click('.share-offline button:text("Copy link")')
await page.waitForSelector('.share-on')
check('Copy link shows the link as on', (await ed(() => document.querySelector('.share-offline b')?.textContent)) === 'Offline copyOn')
check('Copy link puts the link on the clipboard', (await ed(() => navigator.clipboard.readText())) === 'https://friday.jxhn.xyz/s/k7Qm2xVpR4ab')
await page.waitForTimeout(1600)
await shot('04-card-owner-link-on')
await page.click('.share-offline button:text("Stop link")')
check('Stop link needs a second press', (await calls('stopLink')).length === 0 && !!(await page.$('button:text("Stop link?")')))
await page.click('.share-offline button:text("Stop link?")')
await page.waitForTimeout(300)
check('the second press stops the link', (await calls('stopLink')).length === 1 && !(await page.$('.share-on')) && !(await page.$('button:text("Stop link")')))
await page.click('.share-switch')
await closeCard()

// a stored (0.20.0) link: like no link, with Stop link
await select('Pricing research')
await openCard()
check('a stored link shows Stop link and is not on', !!(await page.$('button:text("Stop link")')) && !(await page.$('.share-on')))
await closeCard()

// a member's card
await select('Launch plan')
await openCard()
check('member: no Invite, no Remove, no Offline copy row', !(await page.$('.share-invite')) && !(await page.$('.share-remove')) && !(await page.$('.share-offline')))
check('member: the switch is shown and cannot be changed', await ed(() => document.querySelector('.share-switch')?.disabled === true))
check('member: Leave board', !!(await page.$('button:text("Leave board")')))
await shot('05-card-member')
await closeCard()
await page.click('[data-section="shared"] .board-row[data-id="fxs1"]', { button: 'right' })
check('a member\'s row menu says Leave board, not Delete', (await ed(() => [...document.querySelectorAll('.menu-item')].map((m) => m.textContent).join('|'))).includes('Leave board') && !(await ed(() => [...document.querySelectorAll('.menu-item')].some((m) => m.textContent.startsWith('Delete')))))
await page.keyboard.press('Escape')

// a private board and an error line
await select('Queue design')
await openCard()
check('private board: the first-invite sentence and no people list', !!(await page.$('.share-lede')) && !(await page.$('.share-people')))
await shot('06-card-private')
await closeCard()
await ed(() => { window.__fridayFakeShare.failNext = { error: 'friday could not reach friday.jxhn.xyz. Check your connection and try again.', code: 'offline' } })
await openCard().catch(() => {})
check('an error shows as one line', (await ed(() => document.querySelector('.share-error')?.textContent)) === 'friday could not reach friday.jxhn.xyz. Check your connection and try again.')
await shot('07-card-error')
await closeCard()

// worst case
await page.click('.dev-toggle button:text("Worst case")')
await page.waitForTimeout(300)
await select('Q3 onboarding')
await openCard()
const spill = await ed(() => { const c = document.querySelector('.share-card').getBoundingClientRect(); return [...document.querySelectorAll('.share-card *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > c.right + 0.5 || b.left < c.left - 0.5) }).map((e) => e.className).slice(0, 5) })
check('worst case: nothing leaves the card', spill.length === 0, JSON.stringify(spill))
await shot('08-card-worst')
await closeCard()
const rowSpill = await ed(() => [...document.querySelectorAll('[data-section="shared"] .board-row')].flatMap((row) => { const rb = row.getBoundingClientRect(); return [...row.querySelectorAll('*')].filter((c) => { const b = c.getBoundingClientRect(); return b.width && (b.right > rb.right + 0.5 || b.left < rb.left - 0.5) }).map((c) => c.className) }))
check('worst case: nothing leaves a Shared row', rowSpill.length === 0, JSON.stringify(rowSpill))
await shot('09-sidebar-worst')
check('no page errors', errors.length === 0, errors.join(' | '))

await app.close()
await rm(profile, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed; screenshots in ' + out)
process.exit(failed.length ? 1 : 0)
