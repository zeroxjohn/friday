import type { BoardDO } from './sync/board'

export interface Env {
  DB: D1Database
  BOARD: DurableObjectNamespace<BoardDO>
  FILES: R2Bucket
  ASSETS: Fetcher
  EMAIL?: SendEmail
  ENVIRONMENT: 'production' | 'development' | 'test'
  BASE_URL: string
  RP_ID: string
  EMAIL_FROM: string
  BETTER_AUTH_SECRET: string
  /** R2's S3 endpoint and bucket, for presigned uploads (src/sync/s3.ts). In dev, this Worker's own /__r2. */
  R2_S3_ENDPOINT?: string
  R2_BUCKET?: string
  /** An R2 API key: secrets in production (wrangler secret put), a dev-only value in env.dev. */
  R2_ACCESS_KEY_ID?: string
  R2_SECRET_ACCESS_KEY?: string
}
