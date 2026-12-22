import { describe, it, expect } from 'vitest'
import { createCmsApp } from '../app'
import type { StorageAdapter, SchemaRegistry, ParsedRole } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'

// All five system roles are required by buildRolesRegistry.
const SYSTEM_ROLES: ParsedRole[] = [
  { name: 'admin',   label: 'Admin',   is_system: true, hierarchy_level: 0, permissions: [] },
  { name: 'manager', label: 'Manager', is_system: true, hierarchy_level: 1, permissions: [] },
  { name: 'editor',  label: 'Editor',  is_system: true, hierarchy_level: 2, permissions: [] },
  { name: 'writer',  label: 'Writer',  is_system: true, hierarchy_level: 3, permissions: [] },
  { name: 'viewer',  label: 'Viewer',  is_system: true, hierarchy_level: 4, permissions: [] },
]

const mockStorage: StorageAdapter = {
  type: 'local',
  upload: async () => {},
  delete: async () => {},
  getUrl: () => '',
  getPresignedUploadUrl: async () => ({ upload_url: '', key: '', expires_at: 0 }),
}

const mockRegistry: SchemaRegistry = {
  routes: { base_paths: [] },
  roles: { roles: SYSTEM_ROLES, valid_permissions: [] },
  schemas: {},
  content_types: {},
  paragraph_types: {},
  taxonomy_types: {},
  enum_types: {},
  all_schemas: [],
}

const mockDb = {} as unknown as DrizzlePostgresInstance

describe('createCmsApp', () => {
  it('throws on missing storage with correct message', () => {
    expect(() =>
      createCmsApp({
        storage: undefined as unknown as StorageAdapter,
        registry: mockRegistry,
        db: mockDb,
      })
    ).toThrow(/api\.storage is required but not configured/)
  })

  it('succeeds with storage provided', () => {
    const adapter = createCmsApp({
      storage: mockStorage,
      registry: mockRegistry,
      db: mockDb,
    })
    expect(adapter.app).toBeDefined()
    expect(adapter.prefix).toBe('/api')
  })
})

describe('createCmsApp — adminPrefix', () => {
  const routesOf = (adminPrefix: string) =>
    createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb, adminPrefix }).app.routes
  const keys = (routes: { method: string; path: string }[]) => routes.map((r) => `${r.method} ${r.path}`)

  it('mounts every admin route and middleware under <adminPrefix>/api, and nothing under /admin', () => {
    // MUTATION: leave any one registrar on its default createAdminPaths(), or
    // leave the `/admin/api/*` use() lines in app.ts.
    const routes = routesOf('/dashboard')
    const adminSide = routes.filter((r) => r.path.startsWith('/dashboard') || r.path.startsWith('/admin'))
    for (const r of adminSide) expect(r.path, `${r.method} ${r.path}`).toMatch(/^\/dashboard\/api(\/|$)/)
    expect(routes.filter((r) => r.path.startsWith('/admin/'))).toEqual([])

    expect(keys(routes)).toEqual(
      expect.arrayContaining([
        'POST /dashboard/api/auth/login', // registerAuthRoutes
        'GET /dashboard/api/config', // registerConfigRoute
        'GET /dashboard/api/schema', // registerSchemaRoute
        'GET /dashboard/api/users', // registerUserRoutes
        'GET /dashboard/api/media', // registerAdminMediaRoutes
        'GET /dashboard/api/content', // registerAdminContentRoutes
        'GET /dashboard/api/openapi.json', // the admin document
        'ALL /dashboard/api/*', // authMiddleware and mustChangePasswordCheck
      ])
    )
  })

  it('normalizes the admin prefix', () => {
    // MUTATION: use options.adminPrefix without normalizeAdminPrefix.
    expect(keys(routesOf('dashboard/'))).toContain('GET /dashboard/api/config')
  })

  it('refuses an admin prefix that overlaps the api prefix, and accepts one outside it', () => {
    // MUTATION: never call assertPrefixesDoNotOverlap.
    const build = (adminPrefix: string) => () =>
      createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb, prefix: '/api', adminPrefix })
    expect(build('/api')).toThrow(/overlaps api\.prefix/)
    expect(build('/dashboard')).not.toThrow()
  })

  it('refuses an invalid programmatic.cache.max_entries, and accepts 0', () => {
    // MUTATION: pass options.programmatic.cache through without resolveProgrammaticCache.
    const build = (max_entries: number) => () =>
      createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb, programmatic: { cache: { max_entries } } })
    expect(build(-1)).toThrow('programmatic.cache.max_entries')
    expect(build(0)).not.toThrow()
  })
})

describe('createCmsApp — not found', () => {
  it('answers an unmatched path with the NOT_FOUND envelope', async () => {
    // MUTATION: drop app.notFound. Hono answers with plain-text "404 Not Found".
    const { app } = createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb })
    const res = await app.request('/nowhere')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } })
  })

  it('still lets a route registered after createCmsApp answer', async () => {
    // MUTATION: implement not-found as app.all('*', …) at the end of
    // createCmsApp. The later route (as the Lambda/Vercel admin static route is)
    // is then shadowed and this gets the 404.
    const { app } = createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb })
    app.get('/admin/*', (c) => c.text('panel'))
    const res = await app.request('/admin/media')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('panel')
  })

  it.each([
    ['/api', '/api/media'],
    ['/api', '/api/media/00000000-0000-4000-8000-000000000000'],
    ['/content-api', '/content-api/media'],
  ])('has no public media route under %s: %s is NOT_FOUND', async (prefix, path) => {
    // MUTATION: keep registerPublicMediaRoutes in createCmsApp. The list then
    // answers 200, and the item reaches mockDb instead of the 404 envelope.
    const { app } = createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb, prefix })
    expect(app.routes.map((r) => r.path)).not.toContain(`${prefix}/media`)
    const res = await app.request(path)
    expect(res.status).toBe(404)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')
  })
})
