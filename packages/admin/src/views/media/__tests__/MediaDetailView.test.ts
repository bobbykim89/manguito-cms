import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import type { MediaItem, ParsedRole } from '@bobbykim/manguito-cms-core'
import { useAuthStore } from '../../../stores/auth'
import { useMediaStore } from '../../../stores/media'
import { useSchemaStore } from '../../../stores/schema'
import MediaDetailView from '../MediaDetailView.vue'
import ConfirmDialog from '../../../components/shared/ConfirmDialog.vue'
import { useUiStore } from '../../../stores/ui'

const PHOTO = '0c000000-0000-0000-0000-000000000001'
const CHART = '0c000000-0000-0000-0000-000000000002'

// Reactive, so a test can change the id the way the router does when it
// reuses the page for another item.
const route = reactive({ params: { id: PHOTO } })
const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push, back: vi.fn() }),
}))

const ROLES: ParsedRole[] = [
  { name: 'admin', label: 'Admin', is_system: true, hierarchy_level: 0, permissions: ['media:read', 'media:edit', 'media:delete'] },
]

function media(id: string, alt: string): MediaItem {
  return {
    id, type: 'image', url: `https://cdn.example.com/${id}.png`, mime_type: 'image/png', alt,
    file_size: 1200, reference_count: 0, created_at: new Date(0), updated_at: new Date(0),
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

// The server's media, which the page fetches whether or not the store has a copy.
let serverMedia: Map<string, MediaItem>

// Every request other than a GET, in order.
let writes: { method: string; id: string; body: unknown }[]

// A request held until its test releases it, to finish after the page has moved on.
type Hold = (method: string) => Promise<void> | undefined

function stubServer(hold?: Hold) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const id = url.split('/').pop()!
    await hold?.(method)
    if (method !== 'GET') {
      const body = init?.body ? JSON.parse(init.body as string) as Partial<MediaItem> : undefined
      writes.push({ method, id, body })
      const current = serverMedia.get(id)!
      if (method === 'DELETE') {
        serverMedia.delete(id)
        return json({ ok: true, data: null })
      }
      const updated = { ...current, ...body }
      serverMedia.set(id, updated)
      return json({ ok: true, data: updated })
    }
    const found = serverMedia.get(id)
    return found
      ? json({ ok: true, data: found })
      : json({ ok: false, error: { code: 'NOT_FOUND', message: 'Media item not found' } }, 404)
  }))
}

// Components left mounted would react to the shared route in later tests.
enableAutoUnmount(afterEach)

function gate(matches: (method: string) => boolean) {
  let release!: () => void
  const opened = new Promise<void>(resolve => { release = resolve })
  const hold: Hold = method => (matches(method) ? opened : undefined)
  return { hold, release }
}

let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useSchemaStore().setRoles(ROLES)
  useAuthStore().setUser({ id: 'u1', email: 'me@example.com', role: 'admin' })
  const items = [media(PHOTO, 'A photo'), media(CHART, 'A chart')]
  // The store holds the copies the media library loaded.
  useMediaStore().setItems(items.map(i => ({ ...i })))
  serverMedia = new Map(items.map(i => [i.id, { ...i }]))
  writes = []
  stubServer()
})

afterEach(() => {
  vi.unstubAllGlobals()
  push.mockClear()
})

async function mountFor(id: string) {
  route.params.id = id
  const w = mount(MediaDetailView, { global: { plugins: [pinia], stubs: { teleport: true } } })
  await flushPromises()
  return w
}

function altValue(w: Awaited<ReturnType<typeof mountFor>>) {
  return (w.find('textarea').element as HTMLTextAreaElement).value
}

describe('MediaDetailView', () => {
  // #123: the page used the library's copy and never asked the server.
  // MUTATION: use the store's copy when it has one → a deleted item's page
  // offers Save and Delete, and each fails with 404.
  it('shows not-found for an item deleted since the library loaded, and drops it from the store', async () => {
    serverMedia.delete(PHOTO)
    const w = await mountFor(PHOTO)

    expect(w.text()).toContain('Media item not found.')
    expect(w.find('textarea').exists()).toBe(false)
    // MUTATION: keep the stale entry → the library still shows the deleted item.
    expect(useMediaStore().items.has(PHOTO)).toBe(false)
  })

  // MUTATION: use the store's copy → the page shows alt text another admin replaced.
  it("shows the server's current alt text, not the library's copy", async () => {
    serverMedia.set(PHOTO, media(PHOTO, 'A newer caption'))
    const w = await mountFor(PHOTO)

    expect(altValue(w)).toBe('A newer caption')
  })

  // The router reuses the page when only the id changes, so onMounted doesn't run again.
  // MUTATION: load only on mount → the page keeps showing the first item.
  it('loads the new item when only the id in the URL changes', async () => {
    const w = await mountFor(PHOTO)
    expect(altValue(w)).toBe('A photo')

    route.params.id = CHART
    await flushPromises()

    expect(altValue(w)).toBe('A chart')
  })

  // An unreachable server is not a missing item.
  // MUTATION: show "not found" for every failed load → the admin is told the
  // item is gone when the server just didn't answer.
  it('says the server was unreachable, not that the item is missing, and loads once it answers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const failed = await mountFor(PHOTO)

    expect(failed.text()).toMatch(/couldn't reach the server/i)
    expect(failed.text()).not.toContain('not found')
    expect(useMediaStore().items.has(PHOTO)).toBe(true)
    failed.unmount()

    // The message says to try again: reopening the page with the server back loads the item.
    stubServer()
    const retried = await mountFor(PHOTO)

    expect(altValue(retried)).toBe('A photo')
  })

  // MUTATION: drop the stale-answer guard → the first item's late answer
  // overwrites the page for the second.
  it("ignores a late answer for an item you've already left", async () => {
    let releasePhoto!: () => void
    const photoAnswered = new Promise<void>(resolve => { releasePhoto = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith(PHOTO)) await photoAnswered
      return json({ ok: true, data: serverMedia.get(url.split('/').pop()!) })
    }))

    const w = await mountFor(PHOTO)
    route.params.id = CHART
    await flushPromises()
    expect(altValue(w)).toBe('A chart')

    releasePhoto()
    await flushPromises()

    expect(altValue(w)).toBe('A chart')
  })

  // MUTATION: compare ids instead of loads → going A → B → A lets the first
  // load of A, answering late, replace the second's newer data.
  it('lets only the latest load set the page when the id returns to an earlier item', async () => {
    let photoGets = 0
    let releaseFirst!: () => void
    const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const id = url.split('/').pop()!
      if (id === PHOTO && ++photoGets === 1) {
        await firstHeld
        return json({ ok: true, data: media(PHOTO, 'An old caption') })
      }
      return json({ ok: true, data: serverMedia.get(id) })
    }))

    const w = await mountFor(PHOTO)
    route.params.id = CHART
    await flushPromises()
    route.params.id = PHOTO
    await flushPromises()
    expect(altValue(w)).toBe('A photo')

    releaseFirst()
    await flushPromises()

    expect(altValue(w)).toBe('A photo')
  })

  // The page now stays mounted when the id changes, so an action can finish on
  // another item's page.
  // MUTATION: read the item after the DELETE answers → the item now on screen
  // is dropped from the library and the page jumps away.
  it('removes the deleted item, not the one now on screen, when a delete finishes after you left', async () => {
    const { hold, release } = gate(method => method === 'DELETE')
    stubServer(hold)
    const w = await mountFor(PHOTO)

    await w.findAll('button').find(b => b.text() === 'Delete file')!.trigger('click')
    void w.findComponent(ConfirmDialog).props('onConfirm')()
    route.params.id = CHART
    await flushPromises()
    release()
    await flushPromises()

    expect(useMediaStore().items.has(PHOTO)).toBe(false)
    expect(useMediaStore().items.has(CHART)).toBe(true)
    expect(push).not.toHaveBeenCalled()
    expect(altValue(w)).toBe('A chart')
    expect(useUiStore().toasts.map(t => t.message)).toEqual(['Media item deleted.'])
  })

  // MUTATION: apply a late save's answer to the page → the next Save patches
  // the first item with the second item's caption.
  it("leaves the next item's page alone when a save finishes after you left", async () => {
    const { hold, release } = gate(method => method === 'PATCH')
    stubServer(hold)
    const w = await mountFor(PHOTO)

    await w.find('textarea').setValue('A sunset')
    await w.findAll('button').find(b => b.text() === 'Save alt text')!.trigger('click')
    route.params.id = CHART
    await flushPromises()
    release()
    await flushPromises()

    expect(altValue(w)).toBe('A chart')
    expect(useMediaStore().items.get(PHOTO)?.alt).toBe('A sunset')

    stubServer()
    await w.find('textarea').setValue('A bar chart')
    await w.findAll('button').find(b => b.text() === 'Save alt text')!.trigger('click')
    await flushPromises()

    expect(writes.map(c => c.id)).toEqual([PHOTO, CHART])
  })
})
