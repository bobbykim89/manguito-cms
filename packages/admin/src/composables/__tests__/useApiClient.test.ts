import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { http, HttpResponse } from 'msw'
import { server } from '../../test-utils/server'
import { useApiClient } from '../useApiClient'
import { useAuthStore } from '../../stores/auth'

const mockPush = vi.fn()

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
}))

const ADMIN = '/admin'

beforeEach(() => {
  setActivePinia(createPinia())
  mockPush.mockClear()
})

describe('useApiClient', () => {
  it('successful GET returns { ok: true, data: ... }', async () => {
    server.use(
      http.get(`${ADMIN}/api/items`, () =>
        HttpResponse.json({ ok: true, data: [{ id: 1, name: 'test' }] })
      )
    )
    const { get } = useApiClient()
    const result = await get<{ id: number; name: string }[]>('/items')
    expect(result).toEqual({ ok: true, data: [{ id: 1, name: 'test' }] })
  })

  it('401 → triggers refresh → if refresh succeeds → original call retried', async () => {
    let getCallCount = 0
    server.use(
      http.get(`${ADMIN}/api/protected`, () => {
        getCallCount++
        if (getCallCount === 1) return new HttpResponse(null, { status: 401 })
        return HttpResponse.json({ ok: true, data: 'retry-result' })
      }),
      http.post(`${ADMIN}/api/auth/refresh`, () => new HttpResponse(null, { status: 200 }))
    )
    const { get } = useApiClient()
    const result = await get('/protected')

    // Refresh was attempted and retry succeeded
    expect(getCallCount).toBe(2)
    expect(result).toEqual({ ok: true, data: 'retry-result' })
  })

  it('401 on retry (isRetrying=true) → no further refresh attempt — only one retry maximum', async () => {
    let refreshCount = 0
    server.use(
      // All calls to the resource return 401
      http.get(`${ADMIN}/api/protected`, () =>
        HttpResponse.json(
          { ok: false, error: { code: 'UNAUTHORIZED', message: 'Session expired.' } },
          { status: 401 }
        )
      ),
      http.post(`${ADMIN}/api/auth/refresh`, () => {
        refreshCount++
        return new HttpResponse(null, { status: 200 })
      })
    )
    const { get } = useApiClient()
    await get('/protected')

    // Refresh was attempted exactly once: for the first 401.
    // The retry also got 401 but isRetrying=true, so no second refresh.
    expect(refreshCount).toBe(1)
  })

  it('failed refresh → authStore.clear() called and redirect to login', async () => {
    server.use(
      http.get(`${ADMIN}/api/protected`, () => new HttpResponse(null, { status: 401 })),
      // Refresh endpoint returns 401 → refresh fails
      http.post(`${ADMIN}/api/auth/refresh`, () => new HttpResponse(null, { status: 401 }))
    )
    const authStore = useAuthStore()
    authStore.setUser({ id: 'u1', email: 'test@test.local', role: 'editor' })
    const clearSpy = vi.spyOn(authStore, 'clear')

    const { get } = useApiClient()
    await get('/protected')

    expect(clearSpy).toHaveBeenCalled()
    expect(mockPush).toHaveBeenCalledWith(`${ADMIN}/login`)
  })

  // #121: a request that never got an answer used to reject, so callers that
  // awaited it skipped their cleanup and the page hung on its spinner.
  // MUTATION: let the fetch rejection escape request() → the call rejects.
  it('returns NETWORK_ERROR instead of rejecting when the server is unreachable', async () => {
    server.use(http.get(`${ADMIN}/api/items`, () => HttpResponse.error()))
    const { get } = useApiClient()

    await expect(get('/items')).resolves.toEqual({
      ok: false,
      error: { code: 'NETWORK_ERROR', message: "Couldn't reach the server. Check your connection and try again." },
    })
  })

  // The message above says to try again: once the server answers, the same call succeeds.
  // MUTATION: cache the failure, or leave the client unusable after it → the retry fails.
  it('succeeds on a retry once the server is reachable again', async () => {
    let calls = 0
    server.use(http.get(`${ADMIN}/api/items`, () => {
      calls++
      return calls === 1 ? HttpResponse.error() : HttpResponse.json({ ok: true, data: 'back' })
    }))
    const { get } = useApiClient()

    expect((await get('/items')).ok).toBe(false)
    expect(await get('/items')).toEqual({ ok: true, data: 'back' })
  })

  // A gateway that times out answers with an HTML page, which response.json() rejects.
  // MUTATION: parse the body without a guard → the call rejects with SyntaxError.
  it('returns BAD_RESPONSE with the status when the server answers with something other than JSON', async () => {
    server.use(http.get(`${ADMIN}/api/items`, () =>
      new HttpResponse('<html>Gateway Timeout</html>', { status: 504, headers: { 'content-type': 'text/html' } })))
    const { get } = useApiClient()

    await expect(get('/items')).resolves.toEqual({
      ok: false,
      error: { code: 'BAD_RESPONSE', message: 'The server returned an unexpected response (HTTP 504).' },
    })
  })

  // A dropped connection during the refresh says nothing about the session.
  // MUTATION: treat a failed refresh request as an expired session → the user is logged out.
  it('keeps the session when the refresh request itself cannot reach the server', async () => {
    server.use(
      http.get(`${ADMIN}/api/protected`, () => new HttpResponse(null, { status: 401 })),
      http.post(`${ADMIN}/api/auth/refresh`, () => HttpResponse.error())
    )
    const authStore = useAuthStore()
    authStore.setUser({ id: 'u1', email: 'test@test.local', role: 'editor' })
    const clearSpy = vi.spyOn(authStore, 'clear')

    const { get } = useApiClient()
    const result = await get('/protected')

    expect(result).toMatchObject({ ok: false, error: { code: 'NETWORK_ERROR' } })
    expect(clearSpy).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  // Only a 401 from the refresh route means the session is gone; a gateway or
  // server error says nothing about it.
  // MUTATION: treat any non-ok refresh as denied → a 503 logs the user out.
  it('keeps the session and returns the error when the refresh request fails with a server error', async () => {
    server.use(
      http.get(`${ADMIN}/api/protected`, () => new HttpResponse(null, { status: 401 })),
      http.post(`${ADMIN}/api/auth/refresh`, () => new HttpResponse('<html>Service Unavailable</html>', { status: 503 }))
    )
    const authStore = useAuthStore()
    authStore.setUser({ id: 'u1', email: 'test@test.local', role: 'editor' })
    const clearSpy = vi.spyOn(authStore, 'clear')

    const { get } = useApiClient()
    const result = await get('/protected')

    expect(result).toEqual({
      ok: false,
      error: { code: 'BAD_RESPONSE', message: 'The server returned an unexpected response (HTTP 503).' },
    })
    expect(clearSpy).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  // A proxy's own JSON error has no envelope, and callers read res.error.message.
  // MUTATION: return any parsed JSON as the result → res.error is undefined.
  it('returns BAD_RESPONSE when the JSON body is not the { ok } envelope', async () => {
    server.use(http.get(`${ADMIN}/api/items`, () =>
      HttpResponse.json({ message: 'Internal server error' }, { status: 502 })))
    const { get } = useApiClient()

    await expect(get('/items')).resolves.toEqual({
      ok: false,
      error: { code: 'BAD_RESPONSE', message: 'The server returned an unexpected response (HTTP 502).' },
    })
  })
})
