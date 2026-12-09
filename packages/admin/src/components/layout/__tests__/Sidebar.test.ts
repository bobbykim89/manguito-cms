import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '../../../stores/auth'
import { useUiStore } from '../../../stores/ui'
import Sidebar from '../Sidebar.vue'

const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}))

let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().setUser({ id: 'u1', email: 'me@example.com', role: 'admin' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  push.mockClear()
})

function mountSidebar() {
  return mount(Sidebar, { global: { plugins: [pinia], stubs: { RouterLink: true } } })
}

function logoutButton(w: ReturnType<typeof mountSidebar>) {
  return w.findAll('button').find(b => b.text().includes('Log out'))!
}

describe('Sidebar logout', () => {
  // A logout that never reached the server leaves the session cookies valid, so
  // showing the login page would only look like a logout.
  // MUTATION: clear the session whatever the logout request returns → the user
  // sees the login page while their cookies still work.
  it('keeps you logged in and says so when the logout request cannot reach the server, and logs out on a retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const w = mountSidebar()

    await logoutButton(w).trigger('click')
    await flushPromises()

    expect(useAuthStore().email).toBe('me@example.com')
    expect(push).not.toHaveBeenCalled()
    expect(useUiStore().toasts.map(t => t.message)).toEqual([
      "Couldn't log out: Couldn't reach the server. Check your connection and try again.",
    ])

    // The message says to try again: with the server back, the same button logs out.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })))
    await logoutButton(w).trigger('click')
    await flushPromises()

    expect(useAuthStore().email).toBeFalsy()
    expect(push).toHaveBeenCalledWith('/admin/login')
  })
})
