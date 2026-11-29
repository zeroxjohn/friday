import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultUserDataDir } from '../src/main/mcp/discovery'

describe('the board-mcp shim finds the friday it belongs to', () => {
  const support = join(homedir(), 'Library', 'Application Support')

  it('reads the packaged app folder from the app and the dev folder from a dev build, as index.ts writes them', () => {
    expect(defaultUserDataDir(true, {}, 'darwin')).toBe(join(support, 'friday'))
    expect(defaultUserDataDir(false, {}, 'darwin')).toBe(join(support, 'friday-dev'))
  })

  it('reads FRIDAY_USER_DATA first', () => {
    expect(defaultUserDataDir(false, { FRIDAY_USER_DATA: '/tmp/p' }, 'darwin')).toBe('/tmp/p')
  })
})

