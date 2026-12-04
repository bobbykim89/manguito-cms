import { describe, it, expect, beforeAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { RouterRoute } from 'hono/types'
import { authenticatedRequest, getTestDb, seedRoleUsers, testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createCmsApp, type CreateCmsAppOptions } from '../../app'
import { createLocalAdapter } from '../../storage/adapters/local'
import { ADMIN_EXCLUDED, buildAdminDocument } from '../admin-document'
import type { OpenApiDocument } from '../document-parts'
import { buildPublicDocument } from '../public-document'
import { routeGates, routeKey } from '../route-gates'
import { makeOpenApiFixture } from './openapi.fixture'

// Spec §8 tests 1 and 2: each document lists exactly the routes the app
// registers on its surface, less the explicit exclusions. Building the app
// touches no table, so no rows are seeded.

const fx = makeOpenApiFixture('oapp')

let db: DrizzlePostgresInstance

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
}, 30_000)

type Extra = Pick<CreateCmsAppOptions, 'prefix' | 'versions' | 'graphql'>

function appRoutes(extra: Extra = {}) {
  const built = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers, ...extra })
  return { prefix: built.prefix, routes: built.app.routes }
}

// The public, unversioned GET routes the app registered: under the prefix,
// not under a version segment, and not the document itself.
function registeredPublicGets(prefix: string, routes: ReadonlyArray<{ method: string; path: string }>): string[] {
  const versioned = new RegExp(`^${prefix}/v\\d`)
  const paths = routes
    .filter((r) => r.method === 'GET')
    .map((r) => r.path)
    .filter((p) => p.startsWith(`${prefix}/`) && !versioned.test(p) && p !== `${prefix}/openapi.json`)
  return [...new Set(paths)].sort()
}

// Each documented path in the app's ':param' form.
function documentedPaths(doc: OpenApiDocument): string[] {
  return Object.keys(doc.paths)
    .map((p) => p.replace(/\{([^}]+)\}/g, ':$1'))
    .sort()
}

const documentFor = (prefix: string) =>
  buildPublicDocument({ registry: fx.registry, prefix, name: 'Manguito CMS', rateLimited: false })

describe('the public document matches the registered public routes', () => {
  // MUTATION: drop the singleton loop from buildPublicDocument. The
  // singleton's registered GET is then undocumented in every case below.
  it('an unversioned app', () => {
    const { prefix, routes } = appRoutes()
    expect(documentedPaths(documentFor(prefix))).toEqual(registeredPublicGets(prefix, routes))
  })

  it('a versioned app: its /api/v1 routes are excluded (Review Focus 1)', () => {
    const { prefix, routes } = appRoutes({ versions: { current: 'v1', live: ['v1'], projections: {} } })
    // The versioned pass really registered routes, so the filter is doing work.
    expect(routes.some((r) => r.method === 'GET' && r.path.startsWith('/api/v1/'))).toBe(true)
    const kept = registeredPublicGets(prefix, routes)
    expect(kept.some((p) => p.startsWith('/api/v1/'))).toBe(false)
    expect(documentedPaths(documentFor(prefix))).toEqual(kept)
  })

  it('an app with GraphQL enabled lists no /graphql path (Review Focus 2)', () => {
    const { prefix, routes } = appRoutes({
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
    })
    expect(routes.some((r) => r.path === '/graphql')).toBe(true)
    const doc = documentFor(prefix)
    expect(Object.keys(doc.paths).some((p) => p.includes('graphql'))).toBe(false)
    expect(documentedPaths(doc)).toEqual(registeredPublicGets(prefix, routes))
  })

  it('a custom prefix (spec §8 test 7)', () => {
    const { prefix, routes } = appRoutes({ prefix: '/v2api' })
    expect(prefix).toBe('/v2api')
    const doc = documentFor(prefix)
    expect(documentedPaths(doc)).toEqual(registeredPublicGets(prefix, routes))
    for (const path of Object.keys(doc.paths)) expect(path.startsWith('/v2api/'), path).toBe(true)
  })
})

// ─── Admin ────────────────────────────────────────────────────────────────────

type Operation = { 'x-permission'?: string }

// Each documented operation as a route key in the app's ':param' form, with
// the permission the document records for it.
function documentedAdmin(doc: OpenApiDocument): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const [path, item] of Object.entries(doc.paths as Record<string, Record<string, Operation>>)) {
    for (const [method, op] of Object.entries(item)) {
      out.set(routeKey(method, path.replace(/\{([^}]+)\}/g, ':$1')), op['x-permission'] ?? null)
    }
  }
  return out
}

// The registered admin routes neither documented nor excluded.
function undocumentedAdmin(routes: readonly RouterRoute[], doc: OpenApiDocument): string[] {
  const documented = documentedAdmin(doc)
  const registered = new Set(
    routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/admin/api/')).map((r) => routeKey(r.method, r.path))
  )
  return [...registered].filter((k) => !documented.has(k) && !ADMIN_EXCLUDED.includes(k)).sort()
}

const adminRole = testParsedSchema.roles.roles.find((r) => r.name === 'admin')!
const adminDocumentFor = (routes: readonly RouterRoute[]) =>
  buildAdminDocument({ registry: fx.registry, prefix: '/api', name: 'Manguito CMS', rateLimited: false, routes }, adminRole)

describe('the admin document matches the registered admin routes (spec §8 test 2)', () => {
  it('documents or excludes every admin route, with the gate the route enforces', () => {
    // MUTATION: drop the media confirm route from buildAdminDocument. The
    // registered POST /admin/api/media/confirm/:id is then undocumented.
    const { app } = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers })
    const doc = adminDocumentFor(app.routes)
    expect(undocumentedAdmin(app.routes, doc)).toEqual([])

    // MUTATION: record each operation's permission from a hand-written table
    // that says content:edit for the content POST. Its gate is content:create.
    const gates = routeGates(app.routes)
    for (const [key, permission] of documentedAdmin(doc)) {
      expect(ADMIN_EXCLUDED, key).not.toContain(key)
      expect(gates.get(key)?.permission, key).toBe(permission)
    }
  })

  it('fails for an admin route registered without documentation', () => {
    // The negative control: the check above really catches a new route.
    const { app } = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers })
    app.get('/admin/api/extra', (c) => c.json({ ok: true }))
    expect(undocumentedAdmin(app.routes, adminDocumentFor(app.routes))).toEqual(['GET /admin/api/extra'])
  })

  it.each(['users:read', 'content:delete', 'media:delete'])(
    'the viewer, lacking %s, is refused a route the document gates on it',
    async (permission) => {
      // MUTATION: make requirePermission call next() without checking the
      // role. The viewer's request then gets past the gate.
      const viewer = testParsedSchema.roles.roles.find((r) => r.name === 'viewer')!
      expect(viewer.permissions).not.toContain(permission)
      const { app } = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers })
      const route = [...documentedAdmin(adminDocumentFor(app.routes))].find(([, p]) => p === permission)?.[0]
      expect(route, permission).toBeDefined()
      const [method, path] = route!.split(' ') as [string, string]
      const res = await authenticatedRequest(app, 'viewer', method, path.replace(/:[A-Za-z0-9_]+/g, randomUUID()))
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_PERMISSION' } })
    }
  )
})
