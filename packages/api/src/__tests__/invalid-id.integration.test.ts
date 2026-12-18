import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { authenticatedRequest, getTestDb, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import { singleQueryName } from '../graphql/naming'
import { createOpenApiTables, dropOpenApiTables, makeOpenApiFixture, seedOpenApiRows, type SeededIds } from '../openapi/__tests__/openapi.fixture'

// #105: an id that isn't a uuid must never reach Postgres's uuid cast and come
// back as 500 INTERNAL_ERROR. It gets the answer an unknown uuid gets, status
// and body, on every route the app registers with an :id parameter, so a route
// added later is covered without editing this test.

const fx = makeOpenApiFixture('badid')
const UNKNOWN = '00000000-0000-0000-0000-000000000000'
let db: DrizzlePostgresInstance
let ids: SeededIds

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await createOpenApiTables(db, fx)
  ids = await seedOpenApiRows(db, fx)
}, 30_000)

afterAll(async () => {
  await dropOpenApiTables(db, fx)
})

function makeApp() {
  return createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers }).app
}

describe('a non-uuid id', () => {
  it('gets the same status and body as an unknown uuid on every :id route', async () => {
    // MUTATION: drop the uuid check from any one :id route. Its 'not-a-uuid'
    // request then reaches Postgres and answers 500 INTERNAL_ERROR.
    const app = makeApp()
    const keys = [...new Set(app.routes.filter((r) => r.method !== 'ALL' && r.path.includes(':id')).map((r) => `${r.method} ${r.path}`))]
    expect(keys).toContain(`GET /api/taxonomy/${fx.names.tag}/:id`)
    expect(keys).toContain('POST /admin/api/users/:id/reset-password')

    for (const key of keys) {
      const [method, path] = key.split(' ') as [string, string]
      const call = (id: string) =>
        authenticatedRequest(app, 'admin', method, path.replace(':id', id), method === 'GET' || method === 'DELETE' ? undefined : { body: {} })
      const unknown = await call(UNKNOWN)
      const bad = await call('not-a-uuid')
      expect({ key, status: bad.status, body: await bad.json() }).toEqual({ key, status: unknown.status, body: await unknown.json() })
    }
  })

  it('still serves an existing row requested by its id in upper case', async () => {
    // MUTATION: a lower-case-only pattern. Postgres accepts upper-case uuids,
    // so the seeded media row must still be found, not refused as malformed.
    const app = makeApp()
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/media/${ids.media.toUpperCase()}`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { id: string } }).data.id).toBe(ids.media)
  })

  it('gets null from a GraphQL taxonomy lookup, like an unknown uuid', async () => {
    // MUTATION: drop the uuid check from the taxonomy single resolver. The
    // id then reaches Postgres's uuid cast and the query answers an error.
    const { app } = createCmsApp({
      registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers,
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: false },
    })
    const field = singleQueryName(fx.names.tag)
    const lookup = async (id: string) => {
      const res = await app.request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: `query($id: ID!) { ${field}(id: $id) { id } }`, variables: { id } }),
      })
      return { status: res.status, body: await res.json() }
    }
    expect(await lookup(UNKNOWN)).toEqual({ status: 200, body: { data: { [field]: null } } })
    expect(await lookup('not-a-uuid')).toEqual({ status: 200, body: { data: { [field]: null } } })
  })
})
