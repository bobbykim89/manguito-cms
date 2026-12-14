import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { authenticatedRequest, getTestDb, seedRoleUsers, testRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { programmaticField, z, type SchemaRegistry, type ParsedContentType } from '@bobbykim/manguito-cms-core'
import { createCmsApp, type CreateCmsAppOptions } from '../../app'
import { signToken } from '../../auth/jwt'
import { createLocalAdapter } from '../../storage/adapters/local'
import { parseOrThrow } from '../../__tests__/relation-cardinality.fixture'
import { buildAdminDocument } from '../admin-document'
import type { OpenApiDocument } from '../document-parts'
import { buildPublicDocument } from '../public-document'
import { createOpenApiTables, dropOpenApiTables, makeOpenApiFixture } from './openapi.fixture'

// Spec §7 and §8 tests 6 and 8: the documents are served from the app, built
// on the first docs request (never at startup), cached in the app's own
// closure, and gated like the rest of their surface.

// Counts loads of the handler module: app.ts must reach it only through a
// dynamic import on the first docs request.
const loads = vi.hoisted(() => ({ handler: 0 }))

// createOpenApiDocuments is wrapped so a test can make one load fail.
vi.mock('../handler', async () => {
  loads.handler++
  const actual = await vi.importActual<typeof import('../handler')>('../handler')
  return { ...actual, createOpenApiDocuments: vi.fn(actual.createOpenApiDocuments) }
})

// The real builders, wrapped so each build is counted.
vi.mock('../public-document', async () => {
  const actual = await vi.importActual<typeof import('../public-document')>('../public-document')
  return { ...actual, buildPublicDocument: vi.fn(actual.buildPublicDocument) }
})
vi.mock('../admin-document', async () => {
  const actual = await vi.importActual<typeof import('../admin-document')>('../admin-document')
  return { ...actual, buildAdminDocument: vi.fn(actual.buildAdminDocument) }
})

const fx = makeOpenApiFixture('oasv')

let db: DrizzlePostgresInstance

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await createOpenApiTables(db, fx)
}, 30_000)

afterAll(async () => {
  await dropOpenApiTables(db, fx)
})

beforeEach(() => {
  vi.mocked(buildPublicDocument).mockClear()
  vi.mocked(buildAdminDocument).mockClear()
})

type Extra = Omit<CreateCmsAppOptions, 'registry' | 'db' | 'storage'>

function makeApp(registry: SchemaRegistry = fx.registry, extra: Extra = {}) {
  return createCmsApp({ registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers, ...extra }).app
}

async function documentOf(res: Response): Promise<OpenApiDocument> {
  expect(res.status).toBe(200)
  return (await res.json()) as OpenApiDocument
}

// Every response status any operation in the document declares.
function statuses(doc: OpenApiDocument): Set<string> {
  const out = new Set<string>()
  for (const item of Object.values(doc.paths as Record<string, Record<string, { responses: object }>>)) {
    for (const op of Object.values(item)) for (const status of Object.keys(op.responses)) out.add(status)
  }
  return out
}

// Runs first: the handler module is loaded once per test file, so its count
// is only meaningful before any other test has requested a document.
describe('lazy loading', () => {
  // MUTATION: a static `import { createOpenApiDocuments } from
  // './openapi/handler.js'` in app.ts. Importing the app then loads the
  // handler, so the count is 1 before any request.
  it('creating the app and serving a content route never loads the handler', async () => {
    const app = makeApp()
    const content = await app.request(`/api/${fx.basePath}`)
    expect(content.status).toBe(200)
    expect(loads.handler).toBe(0)

    await documentOf(await app.request('/api/openapi.json'))
    expect(loads.handler).toBe(1)

    await documentOf(await app.request('/api/openapi.json'))
    expect(loads.handler).toBe(1)
  })
})

describe('caching', () => {
  // MUTATION: createOpenApiDocuments builds on every call (no cache). The
  // second request then builds the public document again.
  it('builds the public document once', async () => {
    const app = makeApp()
    const first = await documentOf(await app.request('/api/openapi.json'))
    const second = await documentOf(await app.request('/api/openapi.json'))
    expect(second).toEqual(first)
    expect(buildPublicDocument).toHaveBeenCalledTimes(1)
  })

  // MUTATION: one admin cache slot shared by every role (keyed by nothing).
  // The viewer then gets the admin's document and no second build happens.
  // MUTATION: no admin cache. The second admin request builds again.
  it('builds one admin document per role', async () => {
    const app = makeApp()
    const first = await documentOf(await authenticatedRequest(app, 'admin', 'GET', '/admin/api/openapi.json'))
    const second = await documentOf(await authenticatedRequest(app, 'admin', 'GET', '/admin/api/openapi.json'))
    expect(second).toEqual(first)
    expect(buildAdminDocument).toHaveBeenCalledTimes(1)

    const viewer = await documentOf(await authenticatedRequest(app, 'viewer', 'GET', '/admin/api/openapi.json'))
    expect(buildAdminDocument).toHaveBeenCalledTimes(2)
    expect(vi.mocked(buildAdminDocument).mock.calls.map(([, role]) => role.name)).toEqual(['admin', 'viewer'])
    expect(viewer).not.toEqual(first)
  })
})

describe('a failed load', () => {
  // MUTATION: drop the `.catch` that resets `docs` in app.ts. The rejected
  // promise is then cached and the second request answers 500 too.
  it('is not cached: the next docs request loads again', async () => {
    // Imported here, not at the top: a static import would load the handler
    // before the lazy-loading test runs.
    const { createOpenApiDocuments } = await import('../handler.js')
    vi.mocked(createOpenApiDocuments).mockImplementationOnce(() => {
      throw new Error('handler failed to load')
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const app = makeApp()
      expect((await app.request('/api/openapi.json')).status).toBe(500)
      await documentOf(await app.request('/api/openapi.json'))
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('handler failed to load'))
    } finally {
      errors.mockRestore()
    }
  })
})

describe('dev hot swap', () => {
  const extraName = 'content--oasv_extra'
  const extraBasePath = 'oasv-extras'
  const extra = parseOrThrow(
    {
      name: extraName,
      label: 'Extra',
      type: 'content-type',
      default_base_path: extraBasePath,
      only_one: false,
      fields: [{ tab: { name: 'main', label: 'Main', fields: [{ name: 'title', label: 'Title', type: 'text/plain', required: true }] } }],
    },
    'content-type'
  ) as ParsedContentType
  const swapped: SchemaRegistry = {
    ...fx.registry,
    content_types: { ...fx.registry.content_types, [extraName]: extra },
  }

  // MUTATION: a module-level cache (in app.ts or handler.ts) instead of one in
  // createCmsApp's closure. The swapped-in app then serves the first app's
  // document, which lacks the extra type.
  it('a new app from createCmsApp serves a document of its own registry', async () => {
    const before = await documentOf(await makeApp().request('/api/openapi.json'))
    const after = await documentOf(await makeApp(swapped).request('/api/openapi.json'))

    expect(Object.keys(before.paths)).not.toContain(`/api/${extraBasePath}`)
    expect(Object.keys(after.paths)).toContain(`/api/${extraBasePath}`)
    expect(Object.keys(after.paths)).toContain(`/api/${fx.basePath}`)
    expect(vi.mocked(buildPublicDocument).mock.calls.map(([input]) => input.registry)).toEqual([fx.registry, swapped])
  })
})

describe('the app passes its own settings to the documents', () => {
  // MUTATION: `name: 'Manguito CMS'` in place of cmsName in app.ts.
  it("titles both documents with the config's name", async () => {
    const app = makeApp(fx.registry, { name: 'Acme' })
    const pub = await documentOf(await app.request('/api/openapi.json'))
    const admin = await documentOf(await authenticatedRequest(app, 'admin', 'GET', '/admin/api/openapi.json'))
    expect(pub.info.title).toBe('Acme Public API')
    expect(admin.info.title).toBe('Acme Admin API')
  })

  // Review Focus 5: the document builder gets the prefix the routes use.
  // MUTATION: `prefix: options.prefix ?? '/api'` in place of the normalized
  // prefix in app.ts. The document's paths then read `/cms//…`.
  it('writes the normalized prefix into every public path', async () => {
    const doc = await documentOf(await makeApp(fx.registry, { prefix: '/cms/' }).request('/cms/openapi.json'))
    const paths = Object.keys(doc.paths)
    expect(paths).toContain(`/cms/${fx.basePath}`)
    for (const path of paths) {
      expect(path).toMatch(/^\/cms\//)
      expect(path).not.toContain('//')
    }
  })

  // MUTATION: `rateLimited: true` in place of `listRateLimit !== undefined`.
  // The app with the limiter disabled then documents a 429.
  // MUTATION: `rateLimited: false`. The default app then documents none.
  it('documents a 429 only when list routes are rate limited', async () => {
    const limited = await documentOf(await makeApp().request('/api/openapi.json'))
    const unlimited = await documentOf(await makeApp(fx.registry, { rateLimit: { findAll: '*' } }).request('/api/openapi.json'))
    expect(statuses(limited).has('429')).toBe(true)
    expect(statuses(unlimited).has('429')).toBe(false)
  })
})

describe("the app passes its resolvers' returns to the documents", () => {
  // MUTATION: drop `programmaticReturns` from createCmsApp's
  // createOpenApiDocuments call. The field is then untyped.
  it('types a programmatic field by its resolver’s returns in the public document', async () => {
    const key = `${fx.names.post}::item_only`
    const typed = programmaticField(
      {
        schema: fx.names.post,
        field: 'item_only',
        returns: z.object({ author: z.object({ name: z.string() }) }),
      },
      () => ({ author: { name: 'n' } })
    )
    const resolvers = new Map(fx.resolvers)
    resolvers.set(key, typed)
    const app = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers }).app

    const doc = await documentOf(await app.request('/api/openapi.json'))

    type Prop = { type?: string; properties?: Record<string, Prop> }
    const item = doc.components?.schemas?.[`${fx.names.post}.public-item`] as { properties: Record<string, Prop> }
    expect(item.properties['item_only']!.properties!['author']!.properties!['name']!.type).toBe('string')
  })
})

describe('access', () => {
  // MUTATION: the public document behind the auth middleware.
  it('serves the public document without a login', async () => {
    const res = await makeApp().request('/api/openapi.json')
    expect(res.status).toBe(200)
  })

  // MUTATION: the admin document registered before the blanket /admin/api/*
  // auth use(). No middleware then refuses the request, and it never
  // answers 401.
  it('answers 401 for the admin document without a login', async () => {
    const res = await makeApp().request('/admin/api/openapi.json')
    expect(res.status).toBe(401)
  })

  // MUTATION: adminDocument always given the admin role. The viewer then
  // sees the user routes it cannot call.
  it("serves the viewer its own role's document", async () => {
    const doc = await documentOf(await authenticatedRequest(makeApp(), 'viewer', 'GET', '/admin/api/openapi.json'))
    expect(Object.keys(doc.paths)).not.toContain('/admin/api/users')
    expect(Object.keys(doc.paths)).toContain('/admin/api/content')
  })

  // MUTATION: drop the unknown-role guard in the admin handler. The lookup
  // is then undefined and the build throws, answering 500.
  it('answers 403 INSUFFICIENT_PERMISSION for a role the registry does not know', async () => {
    const viewer = testRoleUsers.find((u) => u.role === 'viewer')!
    const token = await signToken({ user_id: viewer.id, role: 'ghost', token_version: viewer.token_version }, 60)
    const res = await makeApp().request('/admin/api/openapi.json', { headers: { cookie: `auth_token=${token}` } })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      ok: false,
      error: { code: 'INSUFFICIENT_PERMISSION', message: 'Insufficient permission' },
    })
  })
})
