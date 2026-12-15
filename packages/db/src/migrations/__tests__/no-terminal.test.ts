import { describe, it, expect } from 'vitest'
import { DRIZZLE_NO_TTY, createOutputWatch, hasTerminal } from '../index'

describe('hasTerminal', () => {
  it('is true only when both stdin and stdout are terminals', () => {
    // MUTATION: check stdin alone. `manguito migrate | tee log` then counts as
    // a terminal, drizzle-kit can't prompt, and its error goes undetected.
    expect(hasTerminal({ isTTY: true }, { isTTY: true })).toBe(true)
    expect(hasTerminal({ isTTY: true }, { isTTY: false })).toBe(false)
    expect(hasTerminal({ isTTY: false }, { isTTY: true })).toBe(false)
    expect(hasTerminal({}, {})).toBe(false)
  })
})

describe('createOutputWatch', () => {
  it("finds drizzle-kit's no-TTY error split across two chunks", () => {
    // MUTATION: search each chunk on its own. A pipe can split the line
    // anywhere, and the error then goes undetected.
    const watch = createOutputWatch(DRIZZLE_NO_TTY)
    watch.push('Error: Interactive prompts req')
    expect(watch.found()).toBe(false)
    watch.push('uire a TTY terminal (process.stdin.isTTY …)')
    expect(watch.found()).toBe(true)
  })

  it('stays false for output without the error', () => {
    // MUTATION: report found on any output.
    const watch = createOutputWatch(DRIZZLE_NO_TTY)
    watch.push("Reading config file '/tmp/drizzle.config.ts'\n")
    watch.push('No schema changes, nothing to migrate 😴\n')
    expect(watch.found()).toBe(false)
  })
})
