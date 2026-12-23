import { describe, it, expect } from 'vitest'
import { createHitLog } from '../hit-log'

describe('createHitLog', () => {
  it('returns only the hits inside the window, oldest first', () => {
    const log = createHitLog(1000)
    for (const t of [0, 400, 900]) log.record('a', t)
    expect(log.recent('a', 1200)).toEqual([400, 900])
    expect(log.recent('b', 1200)).toEqual([])
  })

  it('counts a hit for exactly the window, so it has left at now = hit + window', () => {
    const log = createHitLog(1000)
    log.record('a', 0)
    expect(log.recent('a', 999)).toEqual([0])
    expect(log.recent('a', 1000)).toEqual([])
  })

  it('forgets a key once its newest hit has left the window', () => {
    // MUTATION: trim a key's hits but never delete the key.
    const log = createHitLog(1000)
    log.record('a', 0)
    log.record('b', 500)
    log.recent('c', 1200)
    expect(log.size).toBe(1)
    log.recent('c', 1600)
    expect(log.size).toBe(0)
  })

  it('keeps a key whose newest hit is inside the window, behind one that has left', () => {
    // a's first hit is older than b's, but its newest is not.
    // MUTATION: don't move a key to the newest end when it is hit again; a
    // then stays at the front and b, behind it, is never forgotten.
    const log = createHitLog(1000)
    log.record('a', 0)
    log.record('b', 100)
    log.record('a', 900)
    log.recent('c', 1150)
    expect(log.size).toBe(1)
    expect(log.recent('a', 1150)).toEqual([900])
  })

  it('holds no more keys than there were hits inside one window', () => {
    // A client that varies its key every request adds no lasting entries.
    // MUTATION: forget keys in recent() only, not in record().
    const log = createHitLog(100)
    for (let t = 0; t < 10_000; t++) log.record(`ip-${t}`, t)
    expect(log.size).toBe(100)
  })

  it('clear() forgets every key', () => {
    const log = createHitLog(1000)
    log.record('a', 0)
    log.clear()
    expect(log.size).toBe(0)
    expect(log.recent('a', 1)).toEqual([])
  })
})
