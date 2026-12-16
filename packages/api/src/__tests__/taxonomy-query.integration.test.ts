import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { getTestDb, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import { isColumnBacked } from '../field-keys'
import type { BakedVersionModel } from '../versions'
import { collectionQueryName } from '../graphql/naming'
import {
  createOpenApiTables,
  dropOpenApiTables,
  makeOpenApiFixture,
  seedOpenApiRows,
  type SeededIds,
} from '../openapi/__tests__/openapi.fixture'

// #164: public taxonomy collections take the content list's query options.
// The fixture's tag taxonomy (built through core's parser) has a text field
// `name`, an image, a paragraph and a many-to-many `related_tags` to itself;
// tag-a and tag-b are published and related to each other.

const fx = makeOpenApiFixture('txq')
const tag = fx.registry.taxonomy_types[fx.names.tag]!
const list = `/api/taxonomy/${fx.names.tag}`

let db: DrizzlePostgresInstance
let ids: SeededIds
let app: ReturnType<typeof createCmsApp>['app']

type Row = Record<string, unknown>
type Body = { ok: boolean; data: Row[] & Row; error?: { code: string; message: string } }

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await createOpenApiTables(db, fx)
  ids = await seedOpenApiRows(db, fx)
  // Fixed timestamps, ordered differently by created_at and updated_at, so a
  // sort the route ignored cannot pass by accident.
  const t = sql.raw(`"${fx.tables.tag}"`)
  await db.execute(sql`UPDATE ${t} SET created_at = '2026-01-01', updated_at = '2026-03-01' WHERE id = ${ids.tagA}`)
  await db.execute(sql`UPDATE ${t} SET created_at = '2026-02-01', updated_at = '2026-01-15' WHERE id = ${ids.tagB}`)
  // A draft, which no public list may return, whatever it is filtered by.
  await db.execute(sql`INSERT INTO ${t} (name, published) VALUES ('tag-draft', false)`)
  app = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers }).app
}, 30_000)

afterAll(async () => {
  await dropOpenApiTables(db, fx)
})

async function get(path: string, on = app): Promise<{ status: number; body: Body }> {
  const res = await on.request(path)
  return { status: res.status, body: (await res.json()) as Body }
}

const names = (body: Body) => body.data.map((r) => r['name'])

describe('public taxonomy query options', () => {
  it('sorts a taxonomy list by sort_by and sort_order', async () => {
    // MUTATION: the taxonomy route ignores sort_by and sort_order, so both
    // come back in the default created_at ascending order, ['tag-a', 'tag-b'].
    expect(names((await get(`${list}?sort_by=updated_at`)).body)).toEqual(['tag-b', 'tag-a'])
    expect(names((await get(`${list}?sort_order=desc`)).body)).toEqual(['tag-b', 'tag-a'])
  })

  it('filters a taxonomy list by a field', async () => {
    // MUTATION: filters not passed to findMany, so both tags come back.
    expect(names((await get(`${list}?filter[name]=tag-b`)).body)).toEqual(['tag-b'])
  })

  it('keeps the list published-only under filter[published]=false', async () => {
    // MUTATION: the route drops published_only when a published filter is
    // present, and drafts become reachable.
    const { status, body } = await get(`${list}?filter[published]=false`)
    expect(status).toBe(200)
    expect(body.data).toEqual([])
  })

  it('expands an included relation on a taxonomy list', async () => {
    // MUTATION: include not passed to findMany, so related_tags stays bare ids.
    const included = (await get(`${list}?include=related_tags`)).body
    const tagA = included.data.find((r) => r['name'] === 'tag-a')!
    expect((tagA['related_tags'] as Row[])[0]!['name']).toBe('tag-b')

    const bare = (await get(list)).body
    const bareA = bare.data.find((r) => r['name'] === 'tag-a')!
    expect(typeof (bareA['related_tags'] as unknown[])[0]).toBe('string')
  })

  it('expands an included relation on a taxonomy item', async () => {
    // MUTATION: the item route calls findOne(id) without include.
    const { status, body } = await get(`${list}/${ids.tagA}?include=related_tags`)
    expect(status).toBe(200)
    expect(((body.data as Row)['related_tags'] as Row[])[0]!['name']).toBe('tag-b')
  })

  it("refuses unknown options with the content route's codes", async () => {
    // MUTATION: the taxonomy route ignores these params, so each answers 200;
    // or the filter message keeps "content type".
    const cases: Array<[string, string, string]> = [
      [`${list}?sort_by=title`, 'INVALID_SORT_FIELD', "'title' is not sortable. Allowed: created_at, updated_at"],
      [`${list}?filter[nope]=x`, 'INVALID_FILTER_FIELD', "Filter field 'nope' does not exist on this taxonomy type"],
      [`${list}?include=nope`, 'INVALID_INCLUDE_FIELD', "'nope' is not a valid relation field"],
      [`${list}/${ids.tagA}?include=nope`, 'INVALID_INCLUDE_FIELD', "'nope' is not a valid relation field"],
      [`${list}?page=0&sort_by=nope`, 'INVALID_PAGINATION', 'page must be ≥ 1 and per_page must be between 1 and 100'],
    ]
    for (const [path, code, message] of cases) {
      const { status, body } = await get(path)
      expect({ path, status, error: body.error }).toEqual({ path, status: 400, error: { code, message } })
    }
  })

  it("uses an older version's own label", async () => {
    // MUTATION: the parser is built from createFieldKeyMap(type.fields), the
    // current registry's names, instead of the served version's map.
    //
    // Invariants of core's buildProjections (PLAN-QUALITY §4): current's
    // projection exposes every column-backed field as f.name, with
    // required: f.required. v1 differs only in exposing `name` as `tag_name`.
    const columns = tag.fields.filter(isColumnBacked)
    const projection = (version: string, rename: boolean) => ({
      version,
      types: {
        [fx.names.tag]: {
          fields: columns.map((f) => ({
            column_name: f.db_column.column_name,
            exposed_as: rename && f.name === 'name' ? 'tag_name' : f.name,
            required: f.required,
          })),
        },
      },
    })
    const model: BakedVersionModel = {
      current: 'v2',
      live: ['v1', 'v2'],
      projections: { v1: projection('v1', true), v2: projection('v2', false) },
    }
    const versioned = createCmsApp({
      registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers, versions: model,
    }).app
    const v1 = `/api/v1/taxonomy/${fx.names.tag}`

    const own = await get(`${v1}?filter[tag_name]=tag-b`, versioned)
    expect(own.status).toBe(200)
    // v1 serves the field under its own label too.
    expect(own.body.data.map((r) => r['tag_name'])).toEqual(['tag-b'])

    const current = await get(`${v1}?filter[name]=tag-b`, versioned)
    expect(current.status).toBe(400)
    expect(current.body.error?.code).toBe('INVALID_FILTER_FIELD')
  })
})

describe('graphql taxonomy query options', () => {
  const field = collectionQueryName(fx.names.tag)
  let gqlApp: ReturnType<typeof createCmsApp>['app']

  beforeAll(() => {
    gqlApp = createCmsApp({
      registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers,
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
    }).app
  })

  async function tags(args: string): Promise<{ names: unknown[] | undefined; total: number | undefined; errors: unknown }> {
    const res = await gqlApp.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: `{ ${field}(${args}) { data { name } meta { total } } }` }),
    })
    const body = (await res.json()) as {
      data?: Record<string, { data: Array<{ name: unknown }>; meta: { total: number } }>
      errors?: unknown
    }
    const result = body.data?.[field]
    return { names: result?.data.map((d) => d.name), total: result?.meta.total, errors: body.errors }
  }

  it('sorts by sortBy and sortOrder', async () => {
    // MUTATION: the args are not declared, so the query fails validation.
    expect(await tags('sortBy: updatedAt')).toMatchObject({ names: ['tag-b', 'tag-a'], errors: undefined })
    expect(await tags('sortOrder: DESC')).toMatchObject({ names: ['tag-b', 'tag-a'], errors: undefined })
  })

  it('filters by a field', async () => {
    // MUTATION: `filter` is not declared.
    expect(await tags('filter: { name: { eq: "tag-b" } }')).toEqual({ names: ['tag-b'], total: 1, errors: undefined })
  })

  it('offers no filter on a many-to-many relation, which has no column', async () => {
    // MUTATION: buildFilterInputType keeps junction-backed references, so the
    // filter is accepted and fails in SQL as an internal error.
    const post = collectionQueryName(fx.names.post)
    const queries = [
      `{ ${field}(filter: { relatedTags: { eq: "${ids.tagB}" } }) { data { name } } }`,
      `{ ${post}(filter: { tags: { eq: "${ids.tagB}" } }) { data { title } } }`,
    ]
    for (const query of queries) {
      const res = await gqlApp.request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      })
      const body = (await res.json()) as { errors?: Array<{ message: string }> }
      expect(body.errors?.[0]?.message, query).toMatch(/is not defined by type/)
    }
  })

  it('filters by a system field', async () => {
    // MUTATION: the nameMap is built without system fields, so createdAt
    // reaches SQL as a column named "createdAt".
    expect(await tags('filter: { createdAt: { gt: "2026-01-15T00:00:00.000Z" } }')).toEqual({
      names: ['tag-b'],
      total: 1,
      errors: undefined,
    })
  })
})
