import { passkeyClient } from '@better-auth/passkey/client'
import { createAuthClient } from 'better-auth/client'
import { emailOTPClient } from 'better-auth/client/plugins'

// The page friday opens in the browser: sign in (passkey or email code), offer a passkey, then send the browser
// back to the app with a one-time code (src/desktop.ts, authorize).

const client = createAuthClient({ baseURL: location.origin, basePath: '/api/auth', plugins: [emailOTPClient(), passkeyClient()] })
const q = new URLSearchParams(location.search)
const request = { challenge: q.get('challenge'), state: q.get('state'), deviceId: q.get('device'), redirectUri: q.get('redirect_uri') ?? 'friday://auth' }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const errorLine = $('error')
let email = ''

function show(view: string) {
  for (const s of document.querySelectorAll<HTMLElement>('section[data-view]')) s.hidden = s.dataset.view !== view
  errorLine.hidden = true
  document.querySelector<HTMLElement>(`section[data-view="${view}"] input`)?.focus()
}
function fail(message: string) {
  errorLine.textContent = message
  errorLine.hidden = false
}
/** Disables the button while its step runs, so a double click never sends two codes. */
async function busy(el: HTMLElement | null, fn: () => Promise<void>) {
  const b = el instanceof HTMLButtonElement ? el : el?.querySelector<HTMLButtonElement>('button[type=submit]')
  if (b) b.disabled = true
  try { await fn() } catch (err) { fail(err instanceof Error ? err.message : String(err)) } finally { if (b) b.disabled = false }
}

async function finish() {
  const r = await fetch('/api/desktop/authorize', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), credentials: 'same-origin' })
  const data = (await r.json()) as { location?: string; error?: string }
  if (!r.ok || !data.location) return fail(r.status === 400 ? 'This sign-in link is not valid. Start again from friday.' : 'Could not finish signing in. Try again.')
  $<HTMLAnchorElement>('open-app').href = data.location
  show('done')
  location.href = data.location
}

/** After an email code: a person with no passkey yet gets the offer to save one. */
async function afterEmail() {
  const { data } = await client.passkey.listUserPasskeys()
  if (data && data.length === 0 && window.PublicKeyCredential) return show('passkey-offer')
  await finish()
}

$('passkey').addEventListener('click', (e) => busy(e.currentTarget as HTMLElement, async () => {
  const r = await client.signIn.passkey()
  if (r?.error) return fail(r.error.message || 'The passkey did not work. Try the email code.')
  await finish()
}))
$('email-form').addEventListener('submit', (e) => { e.preventDefault(); void busy(e.currentTarget as HTMLElement, async () => {
  email = $<HTMLInputElement>('email').value.trim()
  const r = await client.emailOtp.sendVerificationOtp({ email, type: 'sign-in' })
  if (r.error) return fail(r.error.message || 'Could not send the code.')
  $('code-email').textContent = email
  show('code')
}) })
$('code-form').addEventListener('submit', (e) => { e.preventDefault(); void busy(e.currentTarget as HTMLElement, async () => {
  const r = await client.signIn.emailOtp({ email, otp: $<HTMLInputElement>('code').value.trim() })
  if (r.error) return fail(r.error.status === 403 ? 'Too many tries. Ask for a new code.' : 'That code is wrong or expired.')
  await afterEmail()
}) })
$('other-email').addEventListener('click', () => show('start'))
$('add-passkey').addEventListener('click', (e) => busy(e.currentTarget as HTMLElement, async () => {
  const r = await client.passkey.addPasskey({ name: 'friday' })
  if (r?.error) return fail('The passkey was not saved. You can add one later.')
  await finish()
}))
$('skip-passkey').addEventListener('click', (e) => busy(e.currentTarget as HTMLElement, finish))
$('continue').addEventListener('click', (e) => busy(e.currentTarget as HTMLElement, finish))
$('switch').addEventListener('click', (e) => busy(e.currentTarget as HTMLElement, async () => {
  await client.signOut()
  show('start')
}))

async function boot() {
  if (!request.challenge || !request.state || !request.deviceId) return show('invalid')
  const { data } = await client.getSession()
  if (data?.user) {
    $('who').textContent = data.user.email
    return show('continue')
  }
  show('start')
}
void boot()
