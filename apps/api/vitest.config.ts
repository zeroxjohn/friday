import { join } from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc', environment: 'dev' },
      miniflare: {
        bindings: {
          ENVIRONMENT: 'test',
          BETTER_AUTH_SECRET: 'test-only-secret-test-only-secret-0123',
          TEST_MIGRATIONS: await readD1Migrations(join(import.meta.dirname, 'migrations')),
        },
      },
    })),
  ],
  test: { root: import.meta.dirname, include: ['test/**/*.test.ts'], setupFiles: ['./test/apply-migrations.ts'] },
})
