import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { ParsedRole } from '@bobbykim/manguito-cms-core'
import { useAuthStore } from '../../../stores/auth'
import { useSchemaStore } from '../../../stores/schema'
import { useUsersStore } from '../../../stores/users'
import UserFormView from '../UserFormView.vue'

const ME = '0b000000-0000-0000-0000-000000000001'
const OTHER = '0b000000-0000-0000-0000-000000000002'

let routeId = ME
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: routeId } }),
  useRouter: () => ({ push: vi.fn() }),
}))

const ROLES: ParsedRole[] = [
  { name: 'admin', label: 'Admin', is_system: true, hierarchy_level: 0, permissions: ['users:read', 'users:edit'] },
  { name: 'editor', label: 'Editor', is_system: true, hierarchy_level: 2, permissions: [] },
]

function user(id: string, email: string, role: string) {
  return { id, email, role, must_change_password: false, created_at: '', updated_at: '' }
}

let pinia: ReturnType<typeof createPinia>

afterEach(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useSchemaStore().setRoles(ROLES)
  useAuthStore().setUser({ id: ME, email: 'me@example.com', role: 'admin' })
  useUsersStore().setUsers([user(ME, 'me@example.com', 'admin'), user(OTHER, 'other@example.com', 'editor')])
})

async function mountFor(id: string) {
  routeId = id
  const w = mount(UserFormView, { global: { plugins: [pinia] } })
  await flushPromises()
  return w
}

describe('UserFormView', () => {
  // #116: the API refuses every edit to your own account (nobody outranks
  // themselves), so the form must not offer one that always fails with 403.
  // MUTATION: show the Save button on your own profile → the form offers it.
  it('shows your own account read-only, with no Save button, and says who can change it', async () => {
    const w = await mountFor(ME)

    expect(w.find('button[type="submit"]').exists()).toBe(false)
    expect(w.find('#user-email').attributes('readonly')).toBeDefined()
    expect(w.text()).toContain('Admin')
    expect(w.text()).toMatch(/another user who outranks you/i)
  })

  // Enter in the lone email field still submits a form with no submit button.
  // MUTATION: drop the own-profile guard in onSubmit → the PATCH is sent.
  it('sends nothing when your own form is submitted with Enter', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const w = await mountFor(ME)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  // MUTATION: make every profile read-only → another user's form can't be saved.
  it("keeps another user's account editable", async () => {
    const w = await mountFor(OTHER)

    expect(w.find('button[type="submit"]').exists()).toBe(true)
    expect(w.find('#user-email').attributes('readonly')).toBeUndefined()
    expect(w.text()).not.toMatch(/another user who outranks you/i)
  })
})
