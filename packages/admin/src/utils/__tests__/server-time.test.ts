import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { parseServerTime, formatServerTime } from '../server-time'

// #126: the API serves created_at/updated_at as Postgres timestamp text with
// no zone, on the database's UTC clock. new Date(text) reads that as the
// browser's local time, which only matches UTC in a UTC browser, so these tests
// run seven hours behind it. Node applies a TZ assigned at runtime, and each
// test file runs in its own process.
beforeAll(() => {
  vi.stubEnv('TZ', 'America/Phoenix')
})
afterAll(() => {
  vi.unstubAllEnvs()
})

describe('parseServerTime', () => {
  it('runs seven hours behind UTC', () => {
    expect(new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset()).toBe(420)
  })

  // MUTATION: return new Date(text) → the instant is read as local time, 7 hours late.
  it('reads Postgres timestamp text as UTC', () => {
    expect(parseServerTime('2026-12-09 17:35:16.999476')?.toISOString()).toBe('2026-12-09T17:35:16.999Z')
    expect(parseServerTime('2026-12-09 17:35:16')?.toISOString()).toBe('2026-12-09T17:35:16.000Z')
  })

  // A text that names its zone already says which instant it is.
  // MUTATION: append Z to every string → an offset text is rejected or shifted.
  it('keeps the zone of a text that has one', () => {
    expect(parseServerTime('2026-12-09T17:35:16.999Z')?.toISOString()).toBe('2026-12-09T17:35:16.999Z')
    expect(parseServerTime('2026-12-09T10:35:16-07:00')?.toISOString()).toBe('2026-12-09T17:35:16.000Z')
  })

  // MUTATION: return an Invalid Date → the views print "Invalid Date".
  it('returns null for a missing or unreadable value', () => {
    expect(parseServerTime(undefined)).toBeNull()
    expect(parseServerTime(null)).toBeNull()
    expect(parseServerTime('')).toBeNull()
    expect(parseServerTime('not a time')).toBeNull()
    expect(parseServerTime(42)).toBeNull()
  })
})

describe('formatServerTime', () => {
  const DATE_ONLY: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }

  // 03:00 UTC on 10 December is 20:00 on 9 December in Phoenix.
  // MUTATION: format new Date(text) → the list shows 10 December.
  it("shows a server timestamp on the browser's own calendar", () => {
    const sameInstant = new Date(2026, 11, 9, 20, 0, 0)
    expect(formatServerTime('2026-12-10 03:00:00', DATE_ONLY)).toBe(sameInstant.toLocaleDateString(undefined, DATE_ONLY))
    expect(formatServerTime('2026-12-10 03:00:00', DATE_ONLY)).not.toBe(new Date(2026, 11, 10).toLocaleDateString(undefined, DATE_ONLY))
  })

  // MUTATION: format whatever comes back → "Invalid Date" in the table.
  it('shows a dash for a missing or unreadable value', () => {
    expect(formatServerTime(undefined, DATE_ONLY)).toBe('—')
    expect(formatServerTime('not a time', DATE_ONLY)).toBe('—')
  })
})
