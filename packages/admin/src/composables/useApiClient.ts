import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'

type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } }

// A request that never got an answer. Returned rather than thrown, so callers
// that await a request always get to reset their loading state.
const NETWORK_ERROR = {
  ok: false,
  error: { code: 'NETWORK_ERROR', message: "Couldn't reach the server. Check your connection and try again." },
} as const

// An answer that isn't the { ok } envelope, such as a gateway's HTML error page.
function badResponse(status: number) {
  return {
    ok: false,
    error: { code: 'BAD_RESPONSE', message: `The server returned an unexpected response (HTTP ${status}).` },
  } as const
}

function isEnvelope(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  const { ok, error } = body as { ok?: unknown; error?: { message?: unknown } }
  if (ok === true) return true
  return ok === false && typeof error?.message === 'string'
}

export function useApiClient() {
  const router = useRouter()
  const authStore = useAuthStore()

  async function request<T>(
    path: string,
    options?: RequestInit,
    isRetrying = false
  ): Promise<ApiResult<T>> {
    let response: Response
    try {
      response = await fetch(`${__ADMIN_PREFIX__}/api${path}`, {
        ...options,
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...options?.headers,
        },
      })
    } catch {
      return NETWORK_ERROR
    }

    if (response.status === 401 && !isRetrying) {
      const refreshed = await tryRefresh()
      if (refreshed === 'unreachable') return NETWORK_ERROR
      if (typeof refreshed === 'number') return badResponse(refreshed)
      if (refreshed === 'denied') {
        authStore.clear()
        router.push(`${__ADMIN_PREFIX__}/login`)
        return { ok: false, error: { code: 'UNAUTHORIZED', message: 'Session expired.' } }
      }
      return request<T>(path, options, true)
    }

    let body: unknown
    try {
      body = await response.json()
    } catch {
      return badResponse(response.status)
    }
    return isEnvelope(body) ? (body as ApiResult<T>) : badResponse(response.status)
  }

  // 'denied' only for the 401 the refresh route gives a missing, expired or
  // revoked session; any other failure returns its HTTP status and keeps the session.
  async function tryRefresh(): Promise<'refreshed' | 'denied' | 'unreachable' | number> {
    try {
      const res = await fetch(`${__ADMIN_PREFIX__}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      })
      if (res.ok) return 'refreshed'
      return res.status === 401 ? 'denied' : res.status
    } catch {
      return 'unreachable'
    }
  }

  function get<T>(path: string) {
    return request<T>(path, { method: 'GET' })
  }

  function post<T>(path: string, body: unknown) {
    return request<T>(path, { method: 'POST', body: JSON.stringify(body) })
  }

  function patch<T>(path: string, body: unknown) {
    return request<T>(path, { method: 'PATCH', body: JSON.stringify(body) })
  }

  function put<T>(path: string, body: unknown) {
    return request<T>(path, { method: 'PUT', body: JSON.stringify(body) })
  }

  function del(path: string) {
    return request(path, { method: 'DELETE' })
  }

  return { get, post, patch, put, del }
}
