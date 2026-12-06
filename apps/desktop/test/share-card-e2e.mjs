// The Share card, the Shared section and the people in the top bar (docs/share-v2.md, ui/ShareDialog.tsx), against the
// fake share bridge of the dev toggle (renderer/dev/share.ts): nothing reaches friday-api. Screenshots in light and dark.
// node scripts/build.mjs --dev-tools && node test/share-card-e2e.mjs [shots-dir]   (the dev toggle is only in a --dev-tools build)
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
const people = () => ed(() => [...document.querySelectorAll('.share-person:not(.share-anyone)')].map((r) => r.querySelector('.share-tx')?.textContent))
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
  await page.waitForSelector(card + ' .share-links', { timeout: 5000 })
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
check('owner: John · Owner, Maya, Leo invited', JSON.stringify(await people()) === JSON.stringify(['John Nguyen (you)', 'Maya Chen', 'leo@lumen.co']) && (await ed(() => document.querySelector('.share-person:last-child .share-state')?.textContent)) === 'Invited', JSON.stringify(await people()))
// a presence ring (3px box-shadow outside .avatar[data-here]) of an avatar in view must not be clipped by any ancestor
// that clips; an avatar the scroller has scrolled out of view is skipped
const ringClip = () => ed(() => [...document.querySelectorAll('.share-card .avatar[data-here]')].flatMap((a) => {
  const b = a.getBoundingClientRect(); const r = { l: b.left - 3, t: b.top - 3, r: b.right + 3, b: b.bottom + 3 }
  const out = []
  for (let e = a.parentElement; e && e !== document.body; e = e.parentElement) {
    const cs = getComputedStyle(e); if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
    const eb = e.getBoundingClientRect(); const l = eb.left + e.clientLeft, t = eb.top + e.clientTop
    if (b.top < t || b.bottom > t + e.clientHeight) break
    if (r.l < l - 0.5 || r.r > l + e.clientWidth + 0.5 || r.t < t - 0.5 || r.b > t + e.clientHeight + 0.5) out.push((a.closest('.share-person')?.querySelector('.share-tx')?.textContent ?? '?') + ' in ' + e.className)
  }
  return out
}))
check('the card shows presence rings', (await ed(() => document.querySelectorAll('.share-card .avatar[data-here]').length)) > 0)
check('no presence ring is clipped', (await ringClip()).length === 0, JSON.stringify(await ringClip()))
check('the people rows line up with the invite field', await ed(() => Math.abs(document.querySelector('.share-person').getBoundingClientRect().left - document.querySelector('.share-email').getBoundingClientRect().left) < 0.5))
await page.hover('.share-person:nth-child(2)')
await shot('03-card-owner')

await page.fill('.share-email', 'sam@example.com')
await page.click('.share-invite button[type=submit]')
await page.waitForFunction(() => document.querySelectorAll('.share-person:not(.share-anyone)').length === 4)
check('Invite adds a row', (await people()).at(-1) === 'sam@example.com')
await page.hover('.share-person:last-child')
await page.click('.share-person:last-child .share-remove')
await page.waitForFunction(() => document.querySelectorAll('.share-person:not(.share-anyone)').length === 3)
check('Remove takes the row away', !(await people()).some((t) => t.startsWith('sam@')))

await page.click('.share-seg button:text("Edit")')
await page.waitForTimeout(300)
check('Edit calls setJoinByLink', JSON.stringify(await calls('setJoinByLink')) === JSON.stringify([{ boardId: 'fxs0', on: true }]))
check('Edit does not copy', (await ed(() => navigator.clipboard.readText())) !== 'https://friday.jxhn.xyz/b/fxs0')
await page.click('.share-links [aria-label="Copy online link"]')
check('Online link copies the link with its key', /\/b\/fxs0(#k=|$)/.test(await ed(() => navigator.clipboard.readText())), await ed(() => navigator.clipboard.readText()))
check('Online link says Copied', !!(await page.waitForSelector('.share-links [aria-label="Copy online link"][data-copied]:has-text("Copied")', { timeout: 1000 }).catch(() => null)))
await page.click('.share-links [aria-label="Copy offline link"]')
await page.waitForTimeout(300)
check('Offline link puts the offline link on the clipboard', (await ed(() => navigator.clipboard.readText())) === 'https://friday.jxhn.xyz/s/k7Qm2xVpR4ab')
check('no Reset link, no Stop link, no descriptions', !(await page.$('button:text("Reset link"), button:text("Stop link"), .share-lede, .share-note')))
await shot('04-card-owner-edit')
await page.click('.share-seg button:text("View")')
await closeCard()

// a member's card
await select('Launch plan')
await openCard()
check('member: no Invite, no Remove, no offline link', !(await page.$('.share-invite')) && !(await page.$('.share-remove')) && !(await page.$('[aria-label="Copy offline link"]')))
check('member: Anyone with the link as text, no View / Edit', !(await page.$('.share-seg')) && /^Can (view|edit)$/.test(await ed(() => document.querySelector('.share-anyone .share-role')?.textContent)))
check('member: Leave board', !!(await page.$('button:text("Leave board")')))
await shot('05-card-member')
await closeCard()
await page.click('[data-section="shared"] .board-row[data-id="fxs1"]', { button: 'right' })
check('a member\'s row menu says Leave board, not Delete', (await ed(() => [...document.querySelectorAll('.menu-item')].map((m) => m.textContent).join('|'))).includes('Leave board') && !(await ed(() => [...document.querySelectorAll('.menu-item')].some((m) => m.textContent.startsWith('Delete')))))
await page.keyboard.press('Escape')

// a private board and an error line
await select('Queue design')
await openCard()
check('private board: the owner, Anyone with the link, two links', (await page.$$('.share-person')).length === 2 && (await page.$$('.share-links .btn')).length === 2)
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
await ed(() => { const l = document.querySelector('.share-people'); l.scrollTop = 0 })
const ringTop = await ringClip()
check('worst case, scrolled to the top: no presence ring is clipped', ringTop.length === 0, JSON.stringify(ringTop))
await ed(() => { const l = document.querySelector('.share-people'); l.scrollTop = l.scrollHeight })
const ringBottom = await ringClip()
await ed(() => { document.querySelector('.share-people').scrollTop = 0 })
check('worst case, scrolled to the bottom: no presence ring is clipped', ringBottom.length === 0, JSON.stringify(ringBottom))
await shot('08-card-worst')
// per container: no child leaves its person row, the View / Edit control or a link button
const boxSpill = (w, label) => ed(([w, label]) => {
  const card = document.querySelector('.share-card'); card.style.width = w + 'px'
  if (label) document.querySelector('.share-anyone .share-tx b').textContent = label
  return [...document.querySelectorAll('.share-person, .share-seg, .share-links, .share-links .btn')].flatMap((t) => { const tb = t.getBoundingClientRect(); return [...t.querySelectorAll('*')].filter((c) => { const b = c.getBoundingClientRect(); return b.width && (b.right > tb.right + 0.5 || b.left < tb.left - 0.5 || b.bottom > tb.bottom + 0.5) }).map((c) => (t.className || t.tagName) + ' > ' + (c.className.baseVal ?? c.className)) })
}, [w, label])
for (const [w, label] of [[400], [320], [260], [400, 'Jeder mit dem Link kann bearbeiten'], [260, 'Toute personne disposant du lien peut modifier ce tableau']]) {
  const s = await boxSpill(w, label)
  check('nothing leaves its container at ' + w + ' px' + (label ? ' with "' + label + '"' : ''), s.length === 0, JSON.stringify(s))
}
await ed(() => { document.querySelector('.share-card').style.width = ''; document.querySelector('.share-anyone .share-tx b').textContent = 'Anyone with the link' })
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
