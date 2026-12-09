import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import type { ParsedRole } from '@bobbykim/manguito-cms-core'
import { useAuthStore } from '../../../stores/auth'
import { useSchemaStore } from '../../../stores/schema'
import { useUsersStore } from '../../../stores/users'
import UserFormView from '../UserFormView.vue'
import ConfirmDialog from '../../../components/shared/ConfirmDialog.vue'
import { useUiStore } from '../../../stores/ui'

const ME = '0b000000-0000-0000-0000-000000000001'
const OTHER = '0b000000-0000-0000-0000-000000000002'
const PEER = '0b000000-0000-0000-0000-000000000003'
const RETIRED = '0b000000-0000-0000-0000-000000000004'
// On neither the server nor in the users store.
const GONE = '0b000000-0000-0000-0000-000000000005'

// Reactive, so a test can change the id the way the router does when it
// reuses the page for another user.
const route = reactive<{ params: { id?: string | undefined } }>({ params: { id: ME } })
const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push }),
}))

const ROLES: ParsedRole[] = [
  { name: 'admin', label: 'Admin', is_system: true, hierarchy_level: 0, permissions: ['users:read', 'users:create', 'users:edit', 'users:delete'] },
  { name: 'editor', label: 'Editor', is_system: true, hierarchy_level: 2, permissions: [] },
]

type User = ReturnType<typeof user>

function user(id: string, email: string, role: string) {
  return { id, email, role, must_change_password: false, created_at: '', updated_at: '' }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const NOT_FOUND = { ok: false, error: { code: 'NOT_FOUND', message: 'User not found.' } }

// The server's users, which the page fetches whether or not the store has a copy.
let serverUsers: Map<string, User>
// Every request other than a GET, in order.
let writes: { method: string; path: string; body: unknown }[]

// A request held until its test releases it, to finish after the page has moved on.
type Hold = (method: string, path: string) => Promise<void> | undefined

function stubServer(hold?: Hold) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(/^.*\/api/, '')
    const method = init?.method ?? 'GET'
    const id = path.split('/')[2] ?? ''
    await hold?.(method, path)
    if (path.endsWith('/reset-password')) {
      writes.push({ method, path, body: undefined })
      return json({ ok: true, data: { temporary_password: `Tmp-${writes.length}` } })
    }
    if (method === 'DELETE') {
      writes.push({ method, path, body: undefined })
      serverUsers.delete(id)
      return json({ ok: true, data: null })
    }
    if (method === 'GET') {
      const found = serverUsers.get(id)
      return found ? json({ ok: true, data: found }) : json(NOT_FOUND, 404)
    }
    const body = init?.body ? JSON.parse(init.body as string) as Record<string, unknown> : undefined
    writes.push({ method, path, body })
    const found = serverUsers.get(id)
    if (!found) return json(NOT_FOUND, 404)
    return json({ ok: true, data: { ...found, ...body } })
  }))
}

// Components left mounted would react to the shared route in later tests.
enableAutoUnmount(afterEach)

// A gate that holds matching requests until `release` is called.
function gate(matches: (method: string, path: string) => boolean) {
  let release!: () => void
  const opened = new Promise<void>(resolve => { release = resolve })
  const hold: Hold = (method, path) => (matches(method, path) ? opened : undefined)
  return { hold, release }
}

// The temporary password is shown in a read-only input, not as text.
function shownValues(w: { findAll(selector: 'input'): { element: Element }[] }) {
  return w.findAll('input').map(i => (i.element as HTMLInputElement).value)
}

function toastMessages() {
  return useUiStore().toasts.map(t => t.message)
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
  const users = [
    user(ME, 'me@example.com', 'admin'),
    user(OTHER, 'other@example.com', 'editor'),
    user(PEER, 'peer@example.com', 'admin'),
    // A role dropped from roles.json: it has no rank, and the API lets an admin
    // move the user to a known role.
    user(RETIRED, 'retired@example.com', 'retired'),
  ]
  // The store holds the copies the user list loaded.
  useUsersStore().setUsers(users.map(u => ({ ...u })))
  serverUsers = new Map(users.map(u => [u.id, { ...u }]))
  writes = []
  stubServer()
})

async function mountFor(id: string | undefined) {
  route.params.id = id
  const w = mount(UserFormView, { global: { plugins: [pinia], stubs: { teleport: true } } })
  await flushPromises()
  return w
}

function emailValue(w: Awaited<ReturnType<typeof mountFor>>) {
  return (w.find('#user-email').element as HTMLInputElement).value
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
    const w = await mountFor(ME)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(writes).toEqual([])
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
    const w = await mountFor(PEER)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(writes).toEqual([])
  })

  // The API refuses a reset or a delete on a role it can't rank, and lets a
  // PATCH through only when it moves the user to a known role.
  // MUTATION: treat a role missing from the registry as unrankable → the admin
  // can't move the user off it, though the API allows that.
  it('lets a user whose role left roles.json be moved to a known role, and offers nothing else', async () => {
    const w = await mountFor(RETIRED)

    // MUTATION: offer Reset password and Delete → each fails with 400 INVALID_ROLE.
    expect(w.text()).not.toContain('Reset password')
    expect(w.text()).not.toContain('Delete')
    // MUTATION: prefill the removed role → Save sends it back and gets 400.
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeDefined()

    await w.find('#user-role').setValue('editor')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ method: 'PATCH', body: { role: 'editor' } })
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
    serverUsers.set(GONE, user(GONE, 'back@example.com', 'editor'))
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const failed = await mountFor(GONE)

    expect(failed.find('form').exists()).toBe(false)
    expect(failed.find('.animate-spin').exists()).toBe(false)
    expect(failed.text()).toMatch(/couldn't reach the server/i)
    failed.unmount()

    // The message says to try again: reopening the page with the server back loads the user.
    stubServer()
    const retried = await mountFor(GONE)

    expect(retried.find('form').exists()).toBe(true)
    expect(emailValue(retried)).toBe('back@example.com')
    expect(retried.text()).not.toMatch(/couldn't reach the server/i)
  })

  // #123: the page used the user list's copy and never asked the server.
  // MUTATION: use the store's copy when it has one → the deleted user gets the
  // edit form, and Save, Reset password and Delete each fail with 404.
  it('shows not-found for a user deleted since the list loaded, and drops them from the store', async () => {
    serverUsers.delete(OTHER)
    const w = await mountFor(OTHER)

    expect(w.text()).toContain('User not found.')
    expect(w.find('form').exists()).toBe(false)
    expect(w.text()).not.toContain('Reset password')
    // MUTATION: keep the stale row → the user list still shows the deleted user.
    expect(useUsersStore().users.some(u => u.id === OTHER)).toBe(false)
  })

  // The read-only decision (#118) depends on the user's current role.
  // MUTATION: use the store's copy → an editor since promoted to admin still
  // gets Save, Reset password and Delete, and each fails with 403.
  it("decides read-only on the user's current role, not the list's copy", async () => {
    serverUsers.set(OTHER, user(OTHER, 'other@example.com', 'admin'))
    const w = await mountFor(OTHER)

    expect(w.find('button[type="submit"]').exists()).toBe(false)
    expect(w.text()).not.toContain('Reset password')
    expect(w.text()).toMatch(/ask a user who outranks them/i)
  })

  // The router reuses the page when only the id changes, so onMounted doesn't run again.
  // MUTATION: load only on mount → the page keeps showing the first user.
  it('loads the new user when only the id in the URL changes', async () => {
    const w = await mountFor(OTHER)
    expect(emailValue(w)).toBe('other@example.com')

    route.params.id = PEER
    await flushPromises()

    expect(emailValue(w)).toBe('peer@example.com')
    expect(w.text()).toMatch(/ask a user who outranks them/i)
  })

  // MUTATION: keep the load error across an id change → a valid user's page
  // still says "User not found."
  it('clears a load error when the id changes to a user that exists', async () => {
    const w = await mountFor(GONE)
    expect(w.text()).toContain('User not found.')

    route.params.id = OTHER
    await flushPromises()

    expect(w.text()).not.toContain('User not found.')
    expect(emailValue(w)).toBe('other@example.com')
  })

  // MUTATION: drop the stale-answer guard → the first user's late answer
  // overwrites the page for the second.
  it("ignores a late answer for a user you've already left", async () => {
    let releaseOther!: () => void
    const otherAnswered = new Promise<void>(resolve => { releaseOther = resolve })
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith(OTHER)) await otherAnswered
      const id = url.split('/').pop()!
      return json({ ok: true, data: serverUsers.get(id) })
    })
    vi.stubGlobal('fetch', fetchMock)

    const w = await mountFor(OTHER)
    route.params.id = PEER
    await flushPromises()
    expect(emailValue(w)).toBe('peer@example.com')

    releaseOther()
    await flushPromises()

    expect(emailValue(w)).toBe('peer@example.com')
  })

  // MUTATION: compare ids instead of loads → going A → B → A lets the first
  // load of A, failing late, put its error over the second, which succeeded.
  it('lets only the latest load set the page when the id returns to an earlier user', async () => {
    let otherGets = 0
    let releaseFirst!: () => void
    const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const id = url.split('/').pop()!
      if (id === OTHER && ++otherGets === 1) {
        await firstHeld
        throw new TypeError('Failed to fetch')
      }
      return json({ ok: true, data: serverUsers.get(id) })
    }))

    const w = await mountFor(OTHER)
    route.params.id = PEER
    await flushPromises()
    route.params.id = OTHER
    await flushPromises()
    expect(emailValue(w)).toBe('other@example.com')

    releaseFirst()
    await flushPromises()

    expect(w.text()).not.toMatch(/couldn't reach the server/i)
    expect(emailValue(w)).toBe('other@example.com')
  })

  // The page now stays mounted when the id changes, so an action can finish on
  // another user's page.
  // MUTATION: show the reset's answer wherever the page is → user B's page
  // shows user A's temporary password.
  it("keeps a password reset that finishes after you left out of the next user's page, and says how to get one", async () => {
    const { hold, release } = gate((method, path) => method === 'POST' && path.endsWith('/reset-password'))
    stubServer(hold)
    const w = await mountFor(OTHER)

    await w.findAll('button').find(b => b.text() === 'Reset password')!.trigger('click')
    route.params.id = PEER
    await flushPromises()
    release()
    await flushPromises()

    expect(emailValue(w)).toBe('peer@example.com')
    expect(shownValues(w)).not.toContain('Tmp-1')
    expect(toastMessages()).toEqual([
      "Reset the password for other@example.com, but you left the page before its temporary password arrived. Reset it again to get a new one.",
    ])
    expect(toastMessages().join(' ')).not.toContain('Tmp-1')

    // The toast says to reset again: back on that user's page, a reset shows the password.
    stubServer()
    route.params.id = OTHER
    await flushPromises()
    await w.findAll('button').find(b => b.text() === 'Reset password')!.trigger('click')
    await flushPromises()

    expect(shownValues(w)).toContain('Tmp-2')
  })

  // MUTATION: read the id after the DELETE answers → the user now on screen is
  // dropped from the list, and the page jumps to it.
  it('removes the deleted user, not the one now on screen, when a delete finishes after you left', async () => {
    const { hold, release } = gate(method => method === 'DELETE')
    stubServer(hold)
    const w = await mountFor(OTHER)

    await w.findAll('button').find(b => b.text() === 'Delete')!.trigger('click')
    w.findComponent(ConfirmDialog).props('onConfirm')()
    route.params.id = PEER
    await flushPromises()
    release()
    await flushPromises()

    const ids = useUsersStore().users.map(u => u.id)
    expect(ids).not.toContain(OTHER)
    expect(ids).toContain(PEER)
    expect(push).not.toHaveBeenCalled()
    expect(emailValue(w)).toBe('peer@example.com')
    expect(toastMessages()).toEqual(['Deleted other@example.com.'])
  })

  // MUTATION: apply a late save's answer to the page → the next user's page is
  // judged on the saved user's role.
  it("leaves the next user's page alone when a save finishes after you left", async () => {
    const { hold, release } = gate(method => method === 'PATCH')
    stubServer(hold)
    const w = await mountFor(OTHER)

    await w.find('#user-email').setValue('renamed@example.com')
    await w.find('form').trigger('submit')
    route.params.id = RETIRED
    await flushPromises()
    release()
    await flushPromises()

    // RETIRED's page still offers the role picker and Save, not OTHER's answer.
    expect(emailValue(w)).toBe('retired@example.com')
    expect(w.find('#user-role').exists()).toBe(true)
    expect(useUsersStore().users.find(u => u.id === OTHER)?.email).toBe('renamed@example.com')
    expect(toastMessages()).toEqual(['Saved renamed@example.com.'])
  })
})
