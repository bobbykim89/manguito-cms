import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import { authenticatedRequest, getTestDb, seedRoleUsers, testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import { isColumnBacked } from '../field-keys'
import { filterValueMessage as msg } from '../filter-values'
import type { BakedVersionModel } from '../versions'
import { collectionQueryName } from '../graphql/naming'
import { parseOrThrow, tableSql } from './relation-cardinality.fixture'

// #173: a filter value that can't fit its column gets a 400
// INVALID_FILTER_VALUE naming the field and the format, instead of reaching
// Postgres and answering 500. The schema is built through core's real parser
// and has a field of every column type: uuid (owner, id), timestamp
// (starts_on, created_at), integer, decimal (float), boolean.

const names = { item: 'content--fv_item', tag: 'taxonomy--fv_tag' }
const BASE_PATH = 'fv-items'

const registry = buildSchemaRegistry(
  [
    parseOrThrow(
      {
        name: names.tag, label: 'Tag', type: 'taxonomy-type',
        fields: [{ name: 'name', label: 'Name', type: 'text/plain', required: true }],
      },
      'taxonomy-type'
    ),
    parseOrThrow(
      {
        name: names.item, label: 'Item', type: 'content-type', default_base_path: BASE_PATH, only_one: false,
        fields: [{ tab: { name: 'main', label: 'Main', fields: [
          { name: 'title', label: 'Title', type: 'text/plain', required: true },
          { name: 'count', label: 'Count', type: 'integer', required: false },
          { name: 'score', label: 'Score', type: 'float', required: false },
          { name: 'featured', label: 'Featured', type: 'boolean', required: false },
          { name: 'starts_on', label: 'Starts on', type: 'date', required: false },
          { name: 'owner', label: 'Owner', type: 'reference', target: names.tag, rel: 'one-to-one', required: false },
        ] } }],
      },
      'content-type'
    ),
  ],
  { base_paths: [] },
  testParsedSchema.roles
)
const item = registry.content_types[names.item]!
const tag = registry.taxonomy_types[names.tag]!
const list = `/api/${BASE_PATH}`

let db: DrizzlePostgresInstance
let app: ReturnType<typeof createCmsApp>['app']
let itemId: string
let tagId: string

type Row = Record<string, unknown>
type Body = { ok: boolean; data: Row[]; error?: { code: string; message: string } }

async function dropTables(): Promise<void> {
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${item.db.table_name}" CASCADE`))
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${tag.db.table_name}" CASCADE`))
  await db.execute(sql`DELETE FROM base_paths WHERE path = ${BASE_PATH}`)
}

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await dropTables()
  await db.execute(sql.raw(tableSql(tag.db.table_name, tag.system_fields, tag.fields)))
  await db.execute(sql.raw(tableSql(item.db.table_name, item.system_fields, item.fields)))
  await db.execute(sql`INSERT INTO base_paths (name, path) VALUES (${BASE_PATH}, ${BASE_PATH})`)
  const t = sql.raw(`"${tag.db.table_name}"`)
  const i = sql.raw(`"${item.db.table_name}"`)
  tagId = ((await db.execute(sql`INSERT INTO ${t} (name, published) VALUES ('tag-a', true) RETURNING id`)).rows[0] as { id: string }).id
  itemId = (
    (await db.execute(sql`
      INSERT INTO ${i} (slug, base_path_id, published, title, count, score, featured, starts_on, owner)
      VALUES ('one', (SELECT id FROM base_paths WHERE path = ${BASE_PATH}), true, 'One', 3, 4.5, true, '2026-01-31', ${tagId})
      RETURNING id`)).rows[0] as { id: string }
  ).id
  app = createCmsApp({ registry, db, storage: createLocalAdapter() }).app
}, 30_000)

afterAll(async () => {
  await dropTables()
})

async function get(path: string, on = app): Promise<{ status: number; body: Body }> {
  const res = await on.request(path)
  return { status: res.status, body: (await res.json()) as Body }
}

describe('REST filter values', () => {
  it('refuses a value that cannot fit its column on a public content list', async () => {
    // MUTATION: parseFilters checks names only. Each request then reaches
    // Postgres and answers 500 INTERNAL_ERROR.
    const cases: Array<[string, string]> = [
      ['filter[id]=not-a-uuid', msg('id', 'uuid')],
      [`filter[id]=${itemId}&filter[id]=bad`, msg('id', 'uuid')],
      ['filter[owner]=tag-a', msg('owner', 'uuid')],
      ['filter[count]=1.5', msg('count', 'integer')],
      ['filter[count]=99999999999', msg('count', 'integer')],
      ['filter[score]=abc', msg('score', 'decimal')],
      ['filter[featured]=yes', msg('featured', 'boolean')],
      ['filter[starts_on]=2026-02-30', msg('starts_on', 'timestamp')],
      ['filter[created_at][gt]=yesterday', msg('created_at', 'timestamp')],
      ['filter[title]=%00', msg('title', 'varchar')],
    ]
    for (const [query, message] of cases) {
      const { status, body } = await get(`${list}?${query}`)
      expect({ query, status, error: body.error }).toEqual({ query, status: 400, error: { code: 'INVALID_FILTER_VALUE', message } })
    }
  })

  it('finds the row with a value in each documented format', async () => {
    // Proves each message's suggested format clears the error (AGENTS.md).
    // MUTATION: a lower-case-only uuid check, no space separator, no offset,
    // or a 400 for an operator the parser ignores.
    const queries = [
      'filter[title]=One',
      `filter[id]=${itemId.toUpperCase()}`,
      `filter[owner]=${tagId}`,
      'filter[count]=3',
      'filter[count][gte]=-2147483648',
      'filter[score]=4.5',
      'filter[featured]=true',
      'filter[starts_on]=2026-01-31',
      'filter[starts_on][gte]=2026-01-31 00:00:00',
      'filter[created_at][gt]=2020-01-01T00:00:00Z',
      `filter[created_at][lt]=${encodeURIComponent('2099-01-01T00:00:00.123456+05:00')}`,
      'filter[count][foo]=x',
    ]
    for (const query of queries) {
      const { status, body } = await get(`${list}?${query}`)
      expect({ query, status, slugs: body.data?.map((r) => r['slug']) }).toEqual({ query, status: 200, slugs: ['one'] })
    }
  })

  it('refuses a malformed value on a public taxonomy list', async () => {
    // MUTATION: the taxonomy route builds its parser without a column-type lookup.
    const { status, body } = await get(`/api/taxonomy/${names.tag}?filter[id]=nope`)
    expect({ status, error: body.error }).toEqual({ status: 400, error: { code: 'INVALID_FILTER_VALUE', message: msg('id', 'uuid') } })
  })

  it("refuses a malformed value on admin lists and keeps the panel's own request working", async () => {
    // MUTATION: parseListQuery passes no column-type lookup to parseFilters.
    const admin = async (path: string) => {
      const res = await authenticatedRequest(app, 'admin', 'GET', path)
      return { status: res.status, body: (await res.json()) as Body }
    }
    const content = await admin(`/admin/api/content/${names.item}?filter[count]=1.5`)
    expect({ status: content.status, error: content.body.error }).toEqual({
      status: 400,
      error: { code: 'INVALID_FILTER_VALUE', message: msg('count', 'integer') },
    })
    const taxonomy = await admin(`/admin/api/taxonomy/${names.tag}?filter[created_at][lt]=soon`)
    expect({ status: taxonomy.status, error: taxonomy.body.error }).toEqual({
      status: 400,
      error: { code: 'INVALID_FILTER_VALUE', message: msg('created_at', 'timestamp') },
    })
    // ReferenceSelect.vue's request: repeated filter[id] with stored uuids.
    const panel = await admin(`/admin/api/content/${names.item}?filter[id]=${itemId}&filter[id]=${tagId}`)
    expect({ status: panel.status, ids: panel.body.data.map((r) => r['id']) }).toEqual({ status: 200, ids: [itemId] })
  })

  it("types an older version's own label by its column", async () => {
    // MUTATION: the lookup is keyed by label, so `item_count` has no type and
    // 1.5 reaches Postgres (500).
    //
    // Invariants of core's buildProjections (PLAN-QUALITY §4): current's
    // projection exposes every column-backed field as f.name, with
    // required: f.required. v1 differs only in exposing `count` as `item_count`.
    const columns = item.fields.filter(isColumnBacked)
    const projection = (version: string, rename: boolean) => ({
      version,
      types: {
        [names.item]: {
          fields: columns.map((f) => ({
            column_name: f.db_column.column_name,
            exposed_as: rename && f.name === 'count' ? 'item_count' : f.name,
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
    const versioned = createCmsApp({ registry, db, storage: createLocalAdapter(), versions: model }).app

    const bad = await get(`/api/v1/${BASE_PATH}?filter[item_count]=1.5`, versioned)
    expect({ status: bad.status, error: bad.body.error }).toEqual({
      status: 400,
      error: { code: 'INVALID_FILTER_VALUE', message: msg('item_count', 'integer') },
    })
    const good = await get(`/api/v1/${BASE_PATH}?filter[item_count]=3`, versioned)
    expect({ status: good.status, slugs: good.body.data.map((r) => r['slug']) }).toEqual({ status: 200, slugs: ['one'] })
  })
})

describe('GraphQL filter values', () => {
  let gqlApp: ReturnType<typeof createCmsApp>['app']

  beforeAll(() => {
    gqlApp = createCmsApp({
      registry, db, storage: createLocalAdapter(),
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
    }).app
  })

  type GqlBody = {
    data?: Record<string, { data: Row[] } | null> | null
    errors?: Array<{ message: string; extensions?: { code?: string } }>
  }

  async function query(typeName: string, filter: string, select: string): Promise<GqlBody> {
    const field = collectionQueryName(typeName)
    const res = await gqlApp.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: `{ ${field}(filter: { ${filter} }) { data { ${select} } } }` }),
    })
    return (await res.json()) as GqlBody
  }

  it('refuses a malformed value with INVALID_FILTER_VALUE', async () => {
    // MUTATION: collectionResolver ignores translateFilters' failure, or
    // schema.ts passes no column-type lookup. The query then fails in SQL as
    // INTERNAL_ERROR.
    const cases: Array<[string, string, string]> = [
      [names.item, 'id: { eq: "x" }', msg('id', 'uuid')],
      [names.item, 'owner: { in: ["bad"] }', msg('owner', 'uuid')],
      [names.item, 'startsOn: { gt: "2026-02-30" }', msg('startsOn', 'timestamp')],
      [names.item, 'createdAt: { lt: "yesterday" }', msg('createdAt', 'timestamp')],
      [names.tag, 'id: { eq: "x" }', msg('id', 'uuid')],
      [names.item, 'title: { eq: "\\u0000" }', msg('title', 'varchar')],
    ]
    for (const [typeName, filter, message] of cases) {
      const body = await query(typeName, filter, 'id')
      expect({ filter, error: body.errors?.[0] }).toMatchObject({
        filter,
        error: { message, extensions: { code: 'INVALID_FILTER_VALUE' } },
      })
    }
  })

  it('finds the row with a documented value', async () => {
    // Proves the suggested formats clear the error.
    const filters = [
      `id: { eq: "${itemId.toUpperCase()}" }`,
      `owner: { eq: "${tagId}" }`,
      'startsOn: { gte: "2026-01-31 00:00:00" }',
      'createdAt: { gt: "2020-01-01T00:00:00Z" }',
    ]
    for (const filter of filters) {
      const body = await query(names.item, filter, 'title')
      expect({ filter, errors: body.errors, titles: body.data?.[collectionQueryName(names.item)]?.data.map((r) => r['title']) })
        .toEqual({ filter, errors: undefined, titles: ['One'] })
    }
  })
})
