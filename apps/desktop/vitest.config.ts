import { existsSync } from 'node:fs'
import { defineConfig } from 'vitest/config'

// On a CI runner the tests' temp folders live in RAM (tmpfs at /dev/shm). The runner's disk is still writing back the
// install when the tests start, and every SQLite commit that syncs waits behind that writeback: the migration test took
// 0.2 to 2 s, and the shard spent about 1 s a job on the WAL switch of fresh test databases. No test checks durability.
const ram = process.env.CI && existsSync('/dev/shm') ? { TMPDIR: '/dev/shm' } : {}

export default defineConfig({ test: { root: import.meta.dirname, include: ['test/**/*.test.ts'], env: ram } })
