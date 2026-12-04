import { describe, it, expect, beforeAll } from 'vitest'
import { getTestDb, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createCmsApp, type CreateCmsAppOptions } from '../../app'
import { createLocalAdapter } from '../../storage/adapters/local'
import { buildPublicDocument, type OpenApiDocument } from '../public-document'
import { makeOpenApiFixture } from './openapi.fixture'

// Spec §8 test 1: the public document lists exactly the public GET routes the
// app registers. Building the app touches no table, so no rows are seeded.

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

  it('a versioned app: its /api/v1 routes are excluded, and the document is unchanged (Review Focus 1)', () => {
    const { prefix, routes } = appRoutes({ versions: { current: 'v1', live: ['v1'], projections: {} } })
    // The versioned pass really registered routes, so the filter is doing work.
    expect(routes.some((r) => r.method === 'GET' && r.path.startsWith('/api/v1/'))).toBe(true)
    const kept = registeredPublicGets(prefix, routes)
    expect(kept.some((p) => p.startsWith('/api/v1/'))).toBe(false)
    expect(documentedPaths(documentFor(prefix))).toEqual(kept)
    expect(documentFor(prefix)).toEqual(documentFor(appRoutes().prefix))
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
