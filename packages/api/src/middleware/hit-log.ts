/**
 * Recent hits per key (a client IP, or an IP and email) for a sliding-window
 * rate limiter. A hit counts for `windowMs`; a key whose newest hit has left
 * the window is forgotten, so the log holds only keys hit inside the current
 * window and a limiter's global ceiling bounds its size.
 */
export type HitLog = {
  /** The key's hits still inside the window, oldest first. */
  recent(key: string, now: number): readonly number[]
  /** Records a hit for the key at `now`. */
  record(key: string, now: number): void
  /** How many keys the log holds. */
  readonly size: number
  clear(): void
}

export function createHitLog(windowMs: number): HitLog {
  // Kept in order of each key's newest hit: record() moves its key to the end,
  // so every key whose newest hit has left the window is at the front.
  const hits = new Map<string, number[]>()
  const live = (t: number, now: number): boolean => t > now - windowMs

  function forget(now: number): void {
    for (const [key, times] of hits) {
      if (live(times[times.length - 1]!, now)) break
      hits.delete(key)
    }
  }

  function trimmed(key: string, now: number): number[] {
    const times = hits.get(key) ?? []
    let i = 0
    while (i < times.length && !live(times[i]!, now)) i++
    if (i > 0) times.splice(0, i)
    return times
  }

  return {
    recent(key, now) {
      forget(now)
      return trimmed(key, now)
    },
    record(key, now) {
      forget(now)
      const times = trimmed(key, now)
      times.push(now)
      hits.delete(key)
      hits.set(key, times)
    },
    get size() {
      return hits.size
    },
    clear() {
      hits.clear()
    },
  }
}
