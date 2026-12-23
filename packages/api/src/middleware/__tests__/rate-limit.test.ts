import { describe, it, expect, vi, afterEach } from 'vitest'
import { Hono } from 'hono'
import { createRateLimitMiddleware, resolveListRateLimit } from '../rate-limit'
import type { HitLog } from '../hit-log'

// Passes createHitLog through unchanged, keeping each log it builds so a test
// can check how many client IPs the limiter still holds.
const logs = vi.hoisted(() => [] as HitLog[])
vi.mock('../hit-log', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../hit-log')>()
  return {
    ...mod,
    createHitLog: (windowMs: number) => {
      const log = mod.createHitLog(windowMs)
      logs.push(log)
      return log
    },
  }
})

function buildApp(options: Parameters<typeof createRateLimitMiddleware>[0]) {
  const app = new Hono()
  // Each call to buildApp creates a fresh middleware instance with its own in-process state.
  app.use('/list', createRateLimitMiddleware(options))
  app.get('/list', (c) => c.json({ ok: true }))
  return app
}

describe('rate-limit middleware', () => {
  it('authenticated request (valid auth_token cookie) bypasses rate limiter', async () => {
    // maxPerIp=1 so a second unauthenticated request from the same IP would be blocked,
    // but the cookie-carrying request should always pass regardless.
    const app = buildApp({ windowMs: 60_000, maxPerIp: 1, maxGlobal: 500 })
    const ip = '10.0.0.1'

    // consume the one allowed slot
    await app.request('/list', { headers: { 'x-forwarded-for': ip } })

    // authenticated request — must bypass the exhausted per-IP budget
    const res = await app.request('/list', {
      headers: {
        'x-forwarded-for': ip,
        'cookie': 'auth_token=valid-token-here',
      },
    })
    expect(res.status).toBe(200)
  })

  it('per-IP limit: 31st request from same IP returns 429 RATE_LIMITED', async () => {
    const app = buildApp({ windowMs: 60_000, maxPerIp: 30, maxGlobal: 1000 })
    const ip = '10.0.0.2'

    for (let i = 0; i < 30; i++) {
      const r = await app.request('/list', { headers: { 'x-forwarded-for': ip } })
      expect(r.status).toBe(200)
    }

    const res = await app.request('/list', { headers: { 'x-forwarded-for': ip } })
    expect(res.status).toBe(429)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('RATE_LIMITED')
  })

  it('global ceiling: request returns 429 when global count exceeds maxGlobal', async () => {
    const app = buildApp({ windowMs: 60_000, maxPerIp: 100, maxGlobal: 5 })

    // exhaust the global budget using 5 distinct IPs
    for (let i = 0; i < 5; i++) {
      const r = await app.request('/list', { headers: { 'x-forwarded-for': `192.168.1.${i + 1}` } })
      expect(r.status).toBe(200)
    }

    // 6th request from a new IP hits the global ceiling
    const res = await app.request('/list', { headers: { 'x-forwarded-for': '9.9.9.9' } })
    expect(res.status).toBe(429)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('RATE_LIMITED')
  })

  it('429 response includes Retry-After and X-RateLimit-* headers', async () => {
    const app = buildApp({ windowMs: 60_000, maxPerIp: 1, maxGlobal: 500 })
    const ip = '10.0.0.3'

    // consume the one allowed request
    await app.request('/list', { headers: { 'x-forwarded-for': ip } })

    const res = await app.request('/list', { headers: { 'x-forwarded-for': ip } })
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBeTruthy()
    expect(res.headers.get('X-RateLimit-Limit')).toBeTruthy()
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0')
    expect(res.headers.get('X-RateLimit-Reset')).toBeTruthy()
  })

  describe('memory', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('forgets a client IP once its last request has left the window', async () => {
      // MUTATION: keep the per-IP timestamps in a Map that never drops a key.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(0)
      const app = buildApp({ windowMs: 60_000, maxPerIp: 30, maxGlobal: 1000 })
      const log = logs.at(-1)!
      for (let i = 0; i < 50; i++) {
        await app.request('/list', { headers: { 'x-forwarded-for': `10.1.0.${i}` } })
      }
      expect(log.size).toBe(50)
      vi.setSystemTime(60_000)
      const res = await app.request('/list', { headers: { 'x-forwarded-for': '10.2.0.1' } })
      expect(res.status).toBe(200)
      expect(log.size).toBe(1)
    })

    it('does not hold a client IP for a request the global ceiling turned away', async () => {
      // So the log never holds more IPs than maxGlobal.
      // MUTATION: record the IP's hit before checking the global ceiling.
      const app = buildApp({ windowMs: 60_000, maxPerIp: 30, maxGlobal: 2 })
      const log = logs.at(-1)!
      const statuses: number[] = []
      for (let i = 0; i < 5; i++) {
        const res = await app.request('/list', { headers: { 'x-forwarded-for': `10.3.0.${i}` } })
        statuses.push(res.status)
      }
      expect(statuses).toEqual([200, 200, 429, 429, 429])
      expect(log.size).toBe(2)
    })
  })
})

describe('resolveListRateLimit', () => {
  it("returns undefined (limiter disabled) when findAll is '*'", () => {
    expect(resolveListRateLimit({ findAll: '*' })).toBeUndefined()
  })

  it('returns a middleware when rateLimit is undefined (uses defaults)', () => {
    expect(typeof resolveListRateLimit(undefined)).toBe('function')
  })

  it('returns a middleware when findAll is a numeric config', () => {
    expect(typeof resolveListRateLimit({ findAll: { maxPerIp: 5 } })).toBe('function')
  })
})
