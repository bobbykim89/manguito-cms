import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

// spawn is replaced to capture how drizzle-kit is launched; the launch
// options are the contract with the operating system here.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(() => {
    const child = Object.assign(new EventEmitter(), { stdout: null, stderr: null })
    setImmediate(() => child.emit('close', 0, null))
    return child
  }),
}))

import { spawn } from 'node:child_process'
import { MIGRATION_NEEDS_TERMINAL, runDrizzleKit } from '../index'

const platform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.mocked(spawn).mockClear()
})

describe('runDrizzleKit', () => {
  it('runs drizzle-kit through a shell on Windows, where it is a .cmd shim', async () => {
    // MUTATION: spawn 'drizzle-kit' without a shell on Windows. Node can't
    // run node_modules/.bin/drizzle-kit.cmd that way (EINVAL or ENOENT), so
    // `manguito dev` and `migrate` fail to start drizzle-kit at all.
    Object.defineProperty(process, 'platform', { value: 'win32' })

    await runDrizzleKit(['generate', '--config=C:/p/drizzle.config.ts'], 'C:/p', MIGRATION_NEEDS_TERMINAL)

    const [command, args, options] = vi.mocked(spawn).mock.calls[0]!
    expect(command).toBe('drizzle-kit generate --config=C:/p/drizzle.config.ts')
    expect(args).toEqual([])
    expect(options).toMatchObject({ shell: true, cwd: 'C:/p' })
  })

  it('runs drizzle-kit directly elsewhere, with its arguments as an array', async () => {
    // MUTATION: use a shell everywhere. A config path with a space would then
    // split into two arguments.
    Object.defineProperty(process, 'platform', { value: 'linux' })

    await runDrizzleKit(['generate', '--config=/p q/drizzle.config.ts'], '/p q', MIGRATION_NEEDS_TERMINAL)

    const [command, args, options] = vi.mocked(spawn).mock.calls[0]!
    expect(command).toBe('drizzle-kit')
    expect(args).toEqual(['generate', '--config=/p q/drizzle.config.ts'])
    expect(options).toMatchObject({ shell: false, cwd: '/p q' })
  })
})
