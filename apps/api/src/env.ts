export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  EMAIL?: SendEmail
  ENVIRONMENT: 'production' | 'development' | 'test'
  BASE_URL: string
  RP_ID: string
  EMAIL_FROM: string
  BETTER_AUTH_SECRET: string
}
