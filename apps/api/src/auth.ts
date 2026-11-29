import { passkey } from '@better-auth/passkey'
import { betterAuth } from 'better-auth'
import { emailOTP, jwt } from 'better-auth/plugins'
import { sendEmail } from './email'
import type { Env } from './env'

export const ACCESS_TTL_SECONDS = 600
export const AUDIENCE = 'friday'

/** Better Auth runs the browser side: email codes, passkeys and the browser's own session cookie. The desktop app never
 *  holds a Better Auth session; it gets its own tokens from desktop.ts. One instance per request, because the bindings
 *  arrive with the request. */
export function createAuth(env: Env) {
  return betterAuth({
    appName: 'friday',
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BASE_URL,
    basePath: '/api/auth',
    trustedOrigins: [env.BASE_URL],
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
    rateLimit: { enabled: env.ENVIRONMENT !== 'test', storage: 'database' },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        async sendVerificationOTP({ email, otp }) {
          await sendEmail(env, { to: email, subject: `${otp} is your friday code`, text: `Your friday sign-in code is ${otp}. It works for 10 minutes.\n\nIf you did not ask for it, ignore this email.` })
        },
      }),
      passkey({ rpID: env.RP_ID, rpName: 'friday', origin: env.BASE_URL }),
      jwt({
        disableSettingJwtHeader: true,
        jwks: { keyPairConfig: { alg: 'EdDSA', crv: 'Ed25519' } },
        jwt: { issuer: env.BASE_URL, audience: AUDIENCE, expirationTime: ACCESS_TTL_SECONDS + 's' },
      }),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
