import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getTestDb, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import {
  createOpenApiTables,
  dropOpenApiTables,
  makeOpenApiFixture,
  seedOpenApiRows,
  type SeededIds,
} from '../openapi/__tests__/openapi.fixture'

// createCmsApp passes programmatic.cache.max_entries to the programmatic
// resolver. The fixture's post has a programmatic `reading_time` field; here it
// is cached for 60 seconds and counts its calls.

const fx = makeOpenApiFixture('pcl')
const READING_TIME = `${fx.names.post}::reading_time`

let db: DrizzlePostgresInstance
let ids: SeededIds
let calls = 0

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await createOpenApiTables(db, fx)
  ids = await seedOpenApiRows(db, fx)
  fx.resolvers.set(READING_TIME, {
    schema: fx.names.post,
    field: 'reading_time',
    on_list: true,
    cache: { ttl: 60 },
    resolve: () => ++calls,
    __manguito_programmatic: true,
  })
}, 30_000)

afterAll(async () => {
  await dropOpenApiTables(db, fx)
})

async function readPostTwice(app: ReturnType<typeof createCmsApp>['app']): Promise<number> {
  calls = 0
  for (let i = 0; i < 2; i++) {
    const res = await app.request(`/api/${fx.basePath}/${ids.postSlug}`)
    expect(res.status).toBe(200)
  }
  return calls
}

describe('createCmsApp — programmatic.cache', () => {
  it('applies programmatic.cache.max_entries from createCmsApp', async () => {
    // MUTATION: createCmsApp doesn't pass maxEntries to createProgrammaticResolver.
    const { app } = createCmsApp({
      registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers,
      programmatic: { cache: { max_entries: 0 } },
    })
    expect(await readPostTwice(app)).toBe(2)
  })

  it('caches by default when the option is not given', async () => {
    // MUTATION: createCmsApp resolves a missing option to 0.
    const { app } = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers })
    expect(await readPostTwice(app)).toBe(1)
  })
})
