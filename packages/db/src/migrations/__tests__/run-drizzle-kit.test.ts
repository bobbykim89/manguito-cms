import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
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
import { DRIZZLE_NO_TTY, MIGRATION_NEEDS_TERMINAL, PUSH_NEEDS_TERMINAL, runDrizzleKit } from '../index'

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

describe('runDrizzleKit without a terminal', () => {
  it("finds the no-TTY error split on stderr while stdout writes in between", async () => {
    // MUTATION: one watch for both streams. The stdout chunk lands between
    // the two halves of the stderr line, the needle is never contiguous, and
    // drizzle-kit's exit 0 reads as success: the silent no-op again.
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    vi.mocked(spawn).mockImplementationOnce((() => {
      const child = Object.assign(new EventEmitter(), { stdout, stderr })
      setImmediate(async () => {
        const half = Math.floor(DRIZZLE_NO_TTY.length / 2)
        stderr.write(`Error: ${DRIZZLE_NO_TTY.slice(0, half)}`)
        await new Promise((r) => setImmediate(r))
        stdout.write('[⣷] Pulling schema from database...')
        await new Promise((r) => setImmediate(r))
        stderr.write(`${DRIZZLE_NO_TTY.slice(half)} (process.stdin.isTTY …)\n`)
        await new Promise((r) => setImmediate(r))
        child.emit('close', 0, null)
      })
      return child
    }) as never)
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      await expect(runDrizzleKit(['push', '--config=x.ts'], '/p', MIGRATION_NEEDS_TERMINAL)).rejects.toThrow(
        /^MIGRATION_NEEDS_TERMINAL: /,
      )
    } finally {
      out.mockRestore()
      err.mockRestore()
    }
  })
})

describe('runDrizzleKit: errors drizzle-kit prints', () => {
  type Chunk = ['stdout' | 'stderr', string]

  // drizzle-kit as a child that writes `chunks` one tick apart, then closes
  // with `status`.
  function childWriting(chunks: Chunk[], status = 0): void {
    vi.mocked(spawn).mockImplementationOnce((() => {
      const streams = { stdout: new PassThrough(), stderr: new PassThrough() }
      const child = Object.assign(new EventEmitter(), streams)
      setImmediate(async () => {
        for (const [stream, text] of chunks) {
          streams[stream].write(text)
          await new Promise((r) => setImmediate(r))
        }
        child.emit('close', status, null)
      })
      return child
    }) as never)
  }

  async function run(
    args: string[] = ['generate', '--config=x.ts'],
    code: typeof MIGRATION_NEEDS_TERMINAL | typeof PUSH_NEEDS_TERMINAL = MIGRATION_NEEDS_TERMINAL,
  ): Promise<Error | null> {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      return await runDrizzleKit(args, '/p', code).then(
        () => null,
        (e: unknown) => e as Error,
      )
    } finally {
      out.mockRestore()
      err.mockRestore()
    }
  }

  const GENERATE = 'DRIZZLE_KIT_FAILED: drizzle-kit generate reported an error. Its output is above. First error: '
  const PUSH =
    'DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed. ' +
    'Its output is above. First error: '

  it('rejects with DRIZZLE_KIT_FAILED for an error line on stderr, split across chunks', async () => {
    // MUTATION: check each chunk on its own. Neither 'Err' nor 'or: boom'
    // starts like an error, so drizzle-kit's exit 0 reads as success.
    childWriting([['stderr', 'Err'], ['stderr', 'or: boom\n    at x\n']])
    expect((await run())?.message).toBe(`${GENERATE}Error: boom`)
  })

  it("finds pg's lowercase error line", async () => {
    // pg-protocol's DatabaseError has name 'error', so drizzle-kit push's
    // console.error of a failed statement prints "error: …".
    // MUTATION: match only names ending in "Error". A push whose statement
    // failed partway then passes silently.
    childWriting([['stderr', 'error: column "x" of relation "y" contains null values\n    at x\n']])
    expect((await run(['push', '--config=x.ts'], PUSH_NEEDS_TERMINAL))?.message).toMatch(
      /First error: error: column "x" of relation "y" contains null values$/,
    )
  })

  it.each([
    ['an error with no message', 'Error\n    at x\n', 'Error'],
    ['an error with no stack', '[Error: no stack]\n', '[Error: no stack]'],
    ['a class name with a digit', 'S3Error: denied\n', 'S3Error: denied'],
  ])('finds %s', async (_, printed, quoted) => {
    // console.error prints these shapes too (checked on Node 24).
    // MUTATION: require ":", whitespace or "[" after the name, a letters-only
    // name, or the name at the very start. These errors then pass silently.
    childWriting([['stderr', printed]])
    expect((await run())?.message).toBe(`${GENERATE}${quoted}`)
  })

  it('ignores a Node warning on stderr', async () => {
    // MUTATION: fail on any stderr output. Node's own warnings would then
    // fail a migration that succeeded.
    childWriting([['stderr', '(node:123) [DEP0040] DeprecationWarning: The punycode module is deprecated.\n']])
    expect(await run()).toBeNull()
  })

  it('ignores an error-shaped line on stdout', async () => {
    // MUTATION: check stdout too. drizzle-kit writes its own messages there,
    // and a table or migration name can contain "Error".
    childWriting([['stdout', 'Error: boom\n']])
    expect(await run()).toBeNull()
  })

  it('finds an error line with no trailing newline', async () => {
    // MUTATION: check only newline-terminated lines. The last line is then
    // never checked.
    childWriting([['stderr', 'Error: boom']])
    expect((await run())?.message).toBe(`${GENERATE}Error: boom`)
  })

  it('quotes the first error line without its line ending', async () => {
    // MUTATION: quote the last match, or keep the \r of a Windows line end.
    childWriting([['stderr', 'TypeError: first\r\nError: second\r\n']])
    expect((await run())?.message).toBe(`${GENERATE}TypeError: first`)
  })

  it('prefers the printed error to the exit status', async () => {
    // MUTATION: check the exit code first. "exited with status 1" hides the
    // error drizzle-kit printed.
    childWriting([['stderr', 'Error: boom\n']], 1)
    expect((await run())?.message).toMatch(/^DRIZZLE_KIT_FAILED: /)
  })

  it('uses the push wording for push', async () => {
    // MUTATION: one message for both commands. A failed push may have
    // applied some statements, and the message must say so.
    childWriting([['stderr', 'Error: boom\n']])
    expect((await run(['push', '--config=x.ts'], PUSH_NEEDS_TERMINAL))?.message).toBe(`${PUSH}Error: boom`)
  })

  it('keeps the no-TTY error first', async () => {
    // MUTATION: check error lines before the no-TTY sentinel. Its line also
    // starts with "Error:", and its own hint would be lost.
    childWriting([['stderr', `Error: ${DRIZZLE_NO_TTY} (…)\n`]])
    expect((await run())?.message).toMatch(/^MIGRATION_NEEDS_TERMINAL: /)
  })

  it('pipes only stderr when there is a terminal', async () => {
    // MUTATION: inherit stderr with a terminal. The check is then blind
    // whenever a developer runs migrate from a shell.
    const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const stdout = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    try {
      await runDrizzleKit(['generate', '--config=x.ts'], '/p', MIGRATION_NEEDS_TERMINAL)
    } finally {
      for (const [stream, desc] of [[process.stdin, stdin], [process.stdout, stdout]] as const) {
        if (desc) Object.defineProperty(stream, 'isTTY', desc)
        else delete (stream as { isTTY?: boolean }).isTTY
      }
    }
    expect(vi.mocked(spawn).mock.calls[0]![2]).toMatchObject({ stdio: ['inherit', 'inherit', 'pipe'] })
  })
})
