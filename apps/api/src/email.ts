import type { Env } from './env'

export interface Email {
  to: string
  subject: string
  text: string
}

/** Every email friday sends goes through here. To switch to Resend, replace the env.EMAIL.send call with a POST to
 *  api.resend.com/emails. Local runs have no EMAIL binding, so the email goes to the console instead. */
export async function sendEmail(env: Env, email: Email): Promise<void> {
  if (!env.EMAIL) {
    if (env.ENVIRONMENT === 'production') throw new Error('the EMAIL binding is missing')
    console.log(`[dev email] to=${email.to} subject=${email.subject}\n${email.text}`)
    return
  }
  await env.EMAIL.send({ to: email.to, from: env.EMAIL_FROM, subject: email.subject, text: email.text })
}
