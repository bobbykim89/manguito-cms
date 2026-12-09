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
      if (refreshed === 'denied') {
        authStore.clear()
        router.push(`${__ADMIN_PREFIX__}/login`)
        return { ok: false, error: { code: 'UNAUTHORIZED', message: 'Session expired.' } }
      }
      return request<T>(path, options, true)
    }

    try {
      return (await response.json()) as ApiResult<T>
    } catch {
      return {
        ok: false,
        error: { code: 'BAD_RESPONSE', message: `The server returned an unexpected response (HTTP ${response.status}).` },
      }
    }
  }

  async function tryRefresh(): Promise<'refreshed' | 'denied' | 'unreachable'> {
    try {
      const res = await fetch(`${__ADMIN_PREFIX__}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      })
      return res.ok ? 'refreshed' : 'denied'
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
