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
const PEER = '0b000000-0000-0000-0000-000000000003'
const RETIRED = '0b000000-0000-0000-0000-000000000004'
// Not in the users store, so the view fetches it.
const GONE = '0b000000-0000-0000-0000-000000000005'

let routeId = ME
const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: routeId } }),
  useRouter: () => ({ push }),
}))

const ROLES: ParsedRole[] = [
  { name: 'admin', label: 'Admin', is_system: true, hierarchy_level: 0, permissions: ['users:read', 'users:edit', 'users:delete'] },
  { name: 'editor', label: 'Editor', is_system: true, hierarchy_level: 2, permissions: [] },
]

function user(id: string, email: string, role: string) {
  return { id, email, role, must_change_password: false, created_at: '', updated_at: '' }
}

let pinia: ReturnType<typeof createPinia>

afterEach(() => {
  vi.unstubAllGlobals()
  push.mockClear()
})

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useSchemaStore().setRoles(ROLES)
  useAuthStore().setUser({ id: ME, email: 'me@example.com', role: 'admin' })
  useUsersStore().setUsers([
    user(ME, 'me@example.com', 'admin'),
    user(OTHER, 'other@example.com', 'editor'),
    user(PEER, 'peer@example.com', 'admin'),
    // A role dropped from roles.json: it has no rank, and the API lets an admin
    // move the user to a known role.
    user(RETIRED, 'retired@example.com', 'retired'),
  ])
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

  // #118: the API refuses an edit, a password reset and a delete unless your
  // role ranks above the target's current role.
  // MUTATION: make only your own page read-only → a peer admin's page offers
  // Save, Reset password and Delete, and each fails with 403.
  it('shows the account of a user of equal rank read-only, without Save, Reset password or Delete', async () => {
    const w = await mountFor(PEER)

    expect(w.find('button[type="submit"]').exists()).toBe(false)
    expect(w.find('#user-email').attributes('readonly')).toBeDefined()
    expect(w.text()).not.toContain('Reset password')
    expect(w.text()).not.toContain('Delete')
    expect(w.text()).toMatch(/ask a user who outranks them/i)
  })

  it('sends nothing when a higher-or-equal-ranked user\'s form is submitted with Enter', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const w = await mountFor(PEER)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  // The API refuses a reset or a delete on a role it can't rank, and lets a
  // PATCH through only when it moves the user to a known role.
  // MUTATION: treat a role missing from the registry as unrankable → the admin
  // can't move the user off it, though the API allows that.
  it('lets a user whose role left roles.json be moved to a known role, and offers nothing else', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true, data: user(RETIRED, 'retired@example.com', 'editor'),
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const w = await mountFor(RETIRED)

    // MUTATION: offer Reset password and Delete → each fails with 400 INVALID_ROLE.
    expect(w.text()).not.toContain('Reset password')
    expect(w.text()).not.toContain('Delete')
    // MUTATION: prefill the removed role → Save sends it back and gets 400.
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeDefined()

    await w.find('#user-role').setValue('editor')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0]![1] as RequestInit
    expect(JSON.parse(init.body as string)).toMatchObject({ role: 'editor' })
  })

  // MUTATION: make every profile read-only → another user's form can't be saved.
  it("keeps a lower-ranked user's account editable, with Reset password and Delete", async () => {
    const w = await mountFor(OTHER)

    expect(w.text()).toContain('Reset password')
    expect(w.text()).toContain('Delete')

    expect(w.find('button[type="submit"]').exists()).toBe(true)
    expect(w.find('#user-email').attributes('readonly')).toBeUndefined()
    expect(w.text()).not.toMatch(/outranks/i)
  })

  // #121: a user that can't be loaded must not get an empty edit form whose
  // every action fails.
  // MUTATION: drop the load-error branch → the form, Reset password and Delete
  // render with an empty email.
  it('shows not-found with a link back to the list when the user no longer exists', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: false, error: { code: 'NOT_FOUND', message: 'User not found.' },
    }), { status: 404, headers: { 'content-type': 'application/json' } })))
    const w = await mountFor(GONE)

    expect(w.text()).toContain('User not found.')
    expect(w.find('form').exists()).toBe(false)
    expect(w.text()).not.toContain('Reset password')
    expect(w.text()).not.toContain('Delete')

    const back = w.findAll('button').find(b => b.text().includes('Back to users'))
    expect(back).toBeDefined()
    await back!.trigger('click')
    expect(push).toHaveBeenCalledWith({ name: 'user-list' })
  })

  // MUTATION: show the form whenever the load isn't a 404 → an unreachable
  // server gets the empty form again.
  it('shows the error instead of the form when the server is unreachable, and the form once it answers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const failed = await mountFor(GONE)

    expect(failed.find('form').exists()).toBe(false)
    expect(failed.find('.animate-spin').exists()).toBe(false)
    expect(failed.text()).toMatch(/couldn't reach the server/i)
    failed.unmount()

    // The message says to try again: reopening the page with the server back loads the user.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true, data: user(GONE, 'back@example.com', 'editor'),
    }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const retried = await mountFor(GONE)

    expect(retried.find('form').exists()).toBe(true)
    expect((retried.find('#user-email').element as HTMLInputElement).value).toBe('back@example.com')
    expect(retried.text()).not.toMatch(/couldn't reach the server/i)
  })
})
