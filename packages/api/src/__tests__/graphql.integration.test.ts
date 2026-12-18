import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { createPostgresAdapter } from '@bobbykim/manguito-cms-db'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import type {
  SchemaRegistry,
  ParsedContentType,
  ParsedTaxonomyType,
  ParsedRole,
  ProgrammaticFieldDefinition,
  ResolverContext,
} from '@bobbykim/manguito-cms-core'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import type { BakedVersionModel } from '../versions'

const DB_URL = process.env['DB_URL']
if (!DB_URL) throw new Error('DB_URL must be set in .env.test')

const TABLE = 'api_int_gql_post'
const AUTHOR_TABLE = 'api_int_gql_author'

const AUTHOR: ParsedContentType = {
  schema_type: 'content-type', name: 'content--gqlauthor', label: 'Gql Author',
  source_file: 't.yml', only_one: false, default_base_path: 'gqlauthor',
  system_fields: [
    { name: 'id', db_type: 'uuid', primary_key: true, nullable: false },
    { name: 'slug', db_type: 'varchar', nullable: false },
    { name: 'published', db_type: 'boolean', default: 'false', nullable: false },
    { name: 'created_at', db_type: 'timestamp', default: 'now()', nullable: false },
    { name: 'updated_at', db_type: 'timestamp', default: 'now()', nullable: false },
  ],
  fields: [
    { name: 'name', label: 'Name', field_type: 'text/plain', required: true, nullable: false,
      order: 0, validation: { required: true },
      db_column: { column_name: 'name', column_type: 'varchar', nullable: false },
      ui_component: { component: 'text-input' } },
  ],
  ui: { tabs: [] },
  db: { table_name: AUTHOR_TABLE, junction_tables: [] },
  api: { default_base_path: 'gqlauthor', http_methods: ['GET'] },
}

const POST: ParsedContentType = {
  schema_type: 'content-type', name: 'content--gqlpost', label: 'Gql Post',
  source_file: 't.yml', only_one: false, default_base_path: 'gqlpost',
  system_fields: [
    { name: 'id', db_type: 'uuid', primary_key: true, nullable: false },
    { name: 'slug', db_type: 'varchar', nullable: false },
    { name: 'published', db_type: 'boolean', default: 'false', nullable: false },
    { name: 'created_at', db_type: 'timestamp', default: 'now()', nullable: false },
    { name: 'updated_at', db_type: 'timestamp', default: 'now()', nullable: false },
  ],
  fields: [
    { name: 'blog_title', label: 'Title', field_type: 'text/plain', required: true, nullable: false,
      order: 0, validation: { required: true },
      db_column: { column_name: 'blog_title', column_type: 'varchar', nullable: false },
      ui_component: { component: 'text-input' } },
    { name: 'author', label: 'Author', field_type: 'reference', required: false, nullable: true,
      order: 1, validation: { required: false },
      db_column: {
        column_name: 'author_id', column_type: 'uuid', nullable: true,
        foreign_key: { table: AUTHOR_TABLE, column: 'id', on_delete: 'SET NULL' },
      },
      ui_component: { component: 'typeahead-select', ref: 'content--gqlauthor', rel: 'one-to-one' } },
    { name: 'reading_time', label: 'Reading time', field_type: 'programmatic', required: false,
      nullable: true, order: 2, validation: { required: false }, db_column: null,
      ui_component: { component: 'computed-display' } },
    // Reads a media field through ctx.get() — the record a programmatic resolver
    // sees must match REST, where media is a resolved object rather than a raw id.
    { name: 'hero_mime', label: 'Hero mime', field_type: 'programmatic', required: false,
      nullable: true, order: 4, validation: { required: false }, db_column: null,
      ui_component: { component: 'computed-display' } },
    // No on_list: a GraphQL list selecting it gets null plus a warning.
    { name: 'share_count', label: 'Share count', field_type: 'programmatic', required: false,
      nullable: true, order: 5, validation: { required: false }, db_column: null,
      ui_component: { component: 'computed-display' } },
    // A media field's FK column shares its field name — the shape that broke
    // when GraphQL read through repos that resolve relations eagerly.
    { name: 'hero', label: 'Hero', field_type: 'image', required: false, nullable: true,
      order: 3, validation: { required: false },
      db_column: { column_name: 'hero', column_type: 'uuid', nullable: true },
      ui_component: { component: 'file-upload', accepted_mime_types: ['image/png'] } },
  ],
  ui: { tabs: [] },
  db: { table_name: TABLE, junction_tables: [] },
  api: { default_base_path: 'gqlpost', http_methods: ['GET'] },
}

// content--gqlpost's `blog_title` field NAME equals its column. That used to
// make a projection unable to diverge on it: createFieldKeyMapFromProjection's
// collision check walked EVERY field's own registry name and rejected any name
// that equalled a column mapped to a DIFFERENT label — a field's OWN column
// included, once some projection renamed it — so remapping `blog_title` to
// anything else made createCmsApp throw at startup for every version at once.
// Task 7b fixed that false positive (field-keys.ts:133 skips the same-field
// case), so the landmine is gone: both live projections below now project
// `blog_title` and `hero` too, each under its own (unchanged) name, alongside
// `author_id` — proving the fix empirically, since a fixture that still only
// projected `author_id` would never exercise the case that used to crash.
//
// `author` (name `author`, column `author_id`) is kept as the one field that
// diverges per version — it already diverges at the registry level, which is
// what makes it useful here: v1 keeps the registry's own label, v3 (current)
// renames it to `writer`, mirroring how `versioned-routes.integration.test`
// exercises this (current's projection matches the registry name; an older
// version carries the legacy one). `blog_title` and `hero` are projected
// identically in both versions, so their tests probe presence/shape rather
// than a label rename. v2 is deliberately absent from `live` so Task 8 has a
// retired version to probe.
const GQLPOST = 'content--gqlpost'

const TWO_LIVE_MODEL: BakedVersionModel = {
  current: 'v3',
  live: ['v1', 'v3'],
  projections: {
    v1: {
      version: 'v1',
      types: {
        [GQLPOST]: {
          fields: [
            { column_name: 'blog_title', exposed_as: 'blog_title', required: true },
            { column_name: 'author_id', exposed_as: 'author', required: false },
            { column_name: 'hero', exposed_as: 'hero', required: false },
          ],
        },
      },
    },
    v3: {
      version: 'v3',
      types: {
        [GQLPOST]: {
          fields: [
            { column_name: 'blog_title', exposed_as: 'blog_title', required: true },
            { column_name: 'author_id', exposed_as: 'writer', required: false },
            { column_name: 'hero', exposed_as: 'hero', required: false },
          ],
        },
      },
    },
  },
}

const resolvers: Map<string, ProgrammaticFieldDefinition> = new Map([
  [
    'content--gqlpost::reading_time',
    {
      schema: 'content--gqlpost', field: 'reading_time', on_list: true,
      resolve: () => 5, __manguito_programmatic: true,
    },
  ],
  [
    'content--gqlpost::hero_mime',
    {
      schema: 'content--gqlpost', field: 'hero_mime', on_list: true,
      // Deliberately reaches into the resolved media object, the way a resolver
      // written against the REST record shape would.
      resolve: (ctx: ResolverContext) => (ctx.get('hero') as { mime_type?: string } | null)?.mime_type ?? null,
      __manguito_programmatic: true,
    },
  ],
  [
    'content--gqlpost::share_count',
    {
      schema: 'content--gqlpost', field: 'share_count',
      resolve: () => 7, __manguito_programmatic: true,
    },
  ],
])

// buildRolesRegistry (invoked by createCmsApp) requires all five system roles
// present with distinct hierarchy levels — an empty/missing roles array makes
// createCmsApp throw at startup, so this mirrors the fixture used by the other
// integration suites (see public.integration.test.ts).
const SYSTEM_ROLES: ParsedRole[] = [
  { name: 'admin',   label: 'Admin',   is_system: true, hierarchy_level: 0, permissions: [] },
  { name: 'manager', label: 'Manager', is_system: true, hierarchy_level: 1, permissions: [] },
  { name: 'editor',  label: 'Editor',  is_system: true, hierarchy_level: 2, permissions: [] },
  { name: 'writer',  label: 'Writer',  is_system: true, hierarchy_level: 3, permissions: [] },
  { name: 'viewer',  label: 'Viewer',  is_system: true, hierarchy_level: 4, permissions: [] },
]

const registry: SchemaRegistry = {
  routes: { base_paths: [] },
  roles: { roles: SYSTEM_ROLES, valid_permissions: [] },
  schemas: {},
  content_types: { 'content--gqlpost': POST, 'content--gqlauthor': AUTHOR },
  paragraph_types: {},
  taxonomy_types: {},
  enum_types: {},
  all_schemas: [],
}

const pgAdapter = createPostgresAdapter({ url: DB_URL })
let db: DrizzlePostgresInstance
let app: { fetch: (r: Request) => Response | Promise<Response> }

// `resolvers` is required: the registry carries a programmatic field, and
// createCmsApp's validateResolverBindings throws at startup without it.
function makeGraphqlApp(model: BakedVersionModel | undefined) {
  const built = createCmsApp({
    registry,
    db,
    storage: createLocalAdapter(),
    graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
    resolvers,
    ...(model !== undefined && { versions: model }),
  })
  return built.app
}

beforeAll(async () => {
  await pgAdapter.connect()
  db = pgAdapter.getDb()
  // Drop child (post, has the FK) before parent (author).
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${TABLE}"`))
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${AUTHOR_TABLE}"`))
  await db.execute(sql.raw(`CREATE TABLE "${AUTHOR_TABLE}" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug varchar NOT NULL, published boolean NOT NULL DEFAULT false, name varchar NOT NULL, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`))
  await db.execute(sql.raw(`CREATE TABLE "${TABLE}" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug varchar NOT NULL, published boolean NOT NULL DEFAULT false, blog_title varchar NOT NULL, author_id uuid REFERENCES "${AUTHOR_TABLE}"(id) ON DELETE SET NULL, hero uuid, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`))
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS media (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type varchar(50) NOT NULL, url text NOT NULL, mime_type varchar(255) NOT NULL,
      alt text, file_size integer NOT NULL DEFAULT 0,
      width integer, height integer, duration integer,
      created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    )`))
  await db.execute(sql.raw(`INSERT INTO media (id, type, url, mime_type, alt, file_size) VALUES ('11111111-1111-4111-8111-111111111111', 'image', 'https://cdn.example/hero.png', 'image/png', 'Hero alt', 1234) ON CONFLICT (id) DO NOTHING`))
  await db.execute(sql.raw(`INSERT INTO "${AUTHOR_TABLE}" (slug, published, name) VALUES ('ada', true, 'Ada')`))
  await db.execute(sql.raw(`INSERT INTO "${AUTHOR_TABLE}" (slug, published, name) VALUES ('grace', true, 'Grace')`))
  // Draft author — never published. A published post can still carry a FK to
  // it (the FK itself has no published constraint), which is exactly the gap
  // this suite's nested-relation-published tests close: the author must
  // resolve to null on the public surface no matter how the post got the id.
  await db.execute(sql.raw(`INSERT INTO "${AUTHOR_TABLE}" (slug, published, name) VALUES ('ghost', false, 'Ghost Writer')`))
  // Three published, authored posts — two share the 'ada' author — so the
  // batching test below can distinguish a real dataloader-batched fetch
  // (constant query count) from a naive per-row (N+1) fetch (count scales
  // with row count), and prove cross-row dedup of the shared author lookup.
  await db.execute(sql.raw(`INSERT INTO "${TABLE}" (slug, published, blog_title, author_id, hero) VALUES ('published-one', true, 'Published', (SELECT id FROM "${AUTHOR_TABLE}" WHERE slug = 'ada'), '11111111-1111-4111-8111-111111111111')`))
  await db.execute(sql.raw(`INSERT INTO "${TABLE}" (slug, published, blog_title, author_id) VALUES ('published-two', true, 'Published Two', (SELECT id FROM "${AUTHOR_TABLE}" WHERE slug = 'grace'))`))
  await db.execute(sql.raw(`INSERT INTO "${TABLE}" (slug, published, blog_title, author_id) VALUES ('published-three', true, 'Published Three', (SELECT id FROM "${AUTHOR_TABLE}" WHERE slug = 'ada'))`))
  // Published post whose author FK points at the draft 'ghost' author — the
  // draft-target-exposure case. Must resolve author: null on GraphQL.
  await db.execute(sql.raw(`INSERT INTO "${TABLE}" (slug, published, blog_title, author_id) VALUES ('published-four', true, 'Published Four', (SELECT id FROM "${AUTHOR_TABLE}" WHERE slug = 'ghost'))`))
  await db.execute(sql.raw(`INSERT INTO "${TABLE}" (slug, published, blog_title) VALUES ('draft-one', false, 'Draft')`))

  const built = createCmsApp({
    registry, db, storage: createLocalAdapter(),
    graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
    resolvers,
  })
  app = built.app
}, 30_000)

afterAll(async () => {
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${TABLE}"`))
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${AUTHOR_TABLE}"`))
  await pgAdapter.disconnect()
})

async function gql(query: string) {
  const res = await app.fetch(new Request('http://local/graphql', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }),
  }))
  return res.json() as Promise<{ data?: Record<string, never>; errors?: unknown; extensions?: Record<string, unknown> }>
}

describe('graphql integration', () => {
  it('returns only published items in a list query', async () => {
    const body = await gql('{ gqlposts { data { blogTitle } meta { total } } }')
    expect(body.errors).toBeUndefined()
    const gqlposts = (body.data as unknown as { gqlposts: { data: { blogTitle: string }[]; meta: { total: number } } }).gqlposts
    const titles = gqlposts.data.map((d) => d.blogTitle)
    expect(titles).toEqual(['Published', 'Published Two', 'Published Three', 'Published Four'])
    expect(gqlposts.meta.total).toBe(4)
  })

  it('never returns a draft by slug', async () => {
    const body = await gql('{ gqlpost(slug: "draft-one") { blogTitle } }')
    expect(body.errors).toBeUndefined()
    const gqlpost = (body.data as unknown as { gqlpost: unknown }).gqlpost
    expect(gqlpost).toBeNull()
  })

  it('resolves a nested relation in one query, batched (no N+1)', async () => {
    let queryCount = 0
    const original = db.execute.bind(db)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(db as any).execute = (...args: unknown[]) => {
      queryCount++
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (original as any)(...args)
    }
    const body = await gql('{ gqlposts { data { blogTitle author { name } } } }')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(db as any).execute = original
    expect(body.errors).toBeUndefined()
    const gqlposts = (
      body.data as unknown as { gqlposts: { data: { blogTitle: string; author: { name: string } | null }[] } }
    ).gqlposts
    // 4 published, authored posts seeded in beforeAll (published-one/-two/-three/-four),
    // two of which (published-one, published-three) share the 'ada' author — this
    // proves both batching (one query for all 4 rows) and cross-row dedup (Ada's
    // lookup isn't repeated even though 2 rows reference her). published-four's
    // author FK points at the draft 'ghost' author, which must resolve to null —
    // this is the nested-relation published filter this suite guards.
    expect(gqlposts.data.map((d) => d.author?.name ?? null)).toEqual(['Ada', 'Grace', 'Ada', null])
    // Batched path: 1 count query + 1 data query + 1 batched author lookup
    // (`WHERE id IN (...)`, deduped to the 3 distinct author ids referenced,
    // including the draft one filtered out by `AND published = true`) = 3
    // total, independent of the number of posts. A naive per-row (N+1) fetch
    // would instead cost 2 + N — i.e. 6 for these 4 posts. Assert the exact
    // constant, not a loose upper bound, so removing batching fails this test.
    expect(queryCount).toBe(3)
    // Belt-and-suspenders: even if the batched constant above ever needs to
    // move (e.g. a new relation adds a query), the count must stay strictly
    // below the N+1 value for this fixture — proving it doesn't scale with N.
    expect(queryCount).toBeLessThan(2 + gqlposts.data.length)
  })

  it('hides a draft relation target reached via nested traversal (published-only filter)', async () => {
    // Direct assertion for the specific fix: a published post's `author`
    // resolves to null when the FK points at a draft author, proving the
    // dataloader batch function (resolveRelationField with publishedOnly:
    // true) filters the target row rather than trusting the raw FK.
    const body = await gql(
      '{ gqlposts { data { blogTitle author { name } } } }'
    )
    expect(body.errors).toBeUndefined()
    const gqlposts = (
      body.data as unknown as { gqlposts: { data: { blogTitle: string; author: { name: string } | null }[] } }
    ).gqlposts
    const four = gqlposts.data.find((d) => d.blogTitle === 'Published Four')
    expect(four).toBeDefined()
    expect(four!.author).toBeNull()
  })

  // A media field's FK column and its field name are the same, so a repo that
  // resolves relations eagerly overwrites the id with the media object — and the
  // dataloader then hands that object to `WHERE id IN (...)`. GraphQL therefore
  // reads through repos with no eager resolution; this pins that.
  it('resolves a media field to the media object, without erroring', async () => {
    const body = await gql('{ gqlposts(perPage: 1) { data { blogTitle hero { id url mimeType alt } } } }')
    expect(body.errors).toBeUndefined()
    const gqlposts = (body.data as unknown as {
      gqlposts: { data: { hero: Record<string, unknown> | null }[] }
    }).gqlposts
    const first = gqlposts.data[0]!
    expect(first.hero).not.toBeNull()
    expect(first.hero).toMatchObject({
      id: '11111111-1111-4111-8111-111111111111',
      url: 'https://cdn.example/hero.png',
      mimeType: 'image/png',
      alt: 'Hero alt',
    })
  })

  it('returns null for a media field that is not set', async () => {
    const body = await gql('{ gqlpost(slug: "published-two") { hero { id } } }')
    expect(body.errors).toBeUndefined()
    const gqlpost = (body.data as unknown as { gqlpost: { hero: unknown } }).gqlpost
    expect(gqlpost.hero).toBeNull()
  })

  // GraphQL reads through repos that resolve no relations, so a programmatic
  // resolver would otherwise see a raw uuid where REST gives it a media object.
  it('gives programmatic resolvers the same media shape REST does', async () => {
    const body = await gql('{ gqlpost(slug: "published-one") { heroMime } }')
    expect(body.errors).toBeUndefined()
    const gqlpost = (body.data as unknown as { gqlpost: { heroMime: unknown } }).gqlpost
    expect(gqlpost.heroMime).toBe('image/png')
  })

  // The enrichment must not write the resolved object back into the row the
  // media field resolver reads, or that field would hand an object to the
  // dataloader where a uuid is expected.
  it('resolves a media field and a programmatic field reading it in one query', async () => {
    const body = await gql('{ gqlpost(slug: "published-one") { heroMime hero { id mimeType } } }')
    expect(body.errors).toBeUndefined()
    const gqlpost = (body.data as unknown as {
      gqlpost: { heroMime: unknown; hero: Record<string, unknown> | null }
    }).gqlpost
    expect(gqlpost.heroMime).toBe('image/png')
    expect(gqlpost.hero).toMatchObject({ mimeType: 'image/png' })
  })

  it('resolves an on_list programmatic field in a list', async () => {
    const body = await gql('{ gqlposts { data { readingTime } } }')
    expect(body.errors).toBeUndefined()
    const gqlposts = (body.data as unknown as { gqlposts: { data: { readingTime: unknown }[] } }).gqlposts
    expect(gqlposts.data[0]!.readingTime).toBe(5)
  })

  it('returns null with a warning for a list field without on_list', async () => {
    const body = await gql('{ gqlposts { data { shareCount } } }')
    expect(body.errors).toBeUndefined()
    const gqlposts = (body.data as unknown as { gqlposts: { data: { shareCount: unknown }[] } }).gqlposts
    expect(gqlposts.data.length).toBeGreaterThan(1)
    expect(gqlposts.data.every((d) => d.shareCount === null)).toBe(true)
    expect(body.extensions?.['warnings']).toEqual([
      {
        code: 'PROGRAMMATIC_NOT_ON_LIST',
        message: 'Gqlpost.shareCount is not resolved in lists. Set on_list: true in its programmaticField to enable it.',
        field: 'Gqlpost.shareCount',
      },
    ])
  })

  it('rejects a query deeper than maxDepth', async () => {
    const deep = createCmsApp({
      registry, db, storage: createLocalAdapter(),
      graphql: { enabled: true, maxDepth: 1, maxComplexity: 1000, graphiql: false, introspection: true },
      resolvers,
    }).app
    const res = await deep.fetch(
      new Request('http://local/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ gqlposts { data { author { name } } } }' }),
      })
    )
    const body = (await res.json()) as {
      errors?: { message: string; extensions?: { code?: string } }[]
    }
    expect(body.errors?.length).toBeGreaterThan(0)
    // Asserting only that *an* error came back let a masked
    // `INTERNAL_SERVER_ERROR: Unexpected error.` pass as a depth rejection. The
    // caller has to be told their query was too deep, not that the server broke.
    expect(body.errors![0]!.message).toMatch(/depth limit/i)
    expect(body.errors![0]!.extensions?.code).not.toBe('INTERNAL_SERVER_ERROR')
  })

  it('disables introspection when configured off', async () => {
    const prod = createCmsApp({
      registry, db, storage: createLocalAdapter(),
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: false },
      resolvers,
    }).app
    const res = await prod.fetch(
      new Request('http://local/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ __schema { types { name } } }' }),
      })
    )
    const body = (await res.json()) as { errors?: unknown[] }
    expect(body.errors?.length).toBeGreaterThan(0)
  })

  // The GraphiQL explorer is served as an HTML page whose UI bundle comes from a
  // CDN and whose bootstrap is inline script. The app-wide strict CSP
  // (script-src 'self') blocks both, so the page renders as the un-substituted
  // "Loading __TITLE__..." shell. These two cases pin the scoped exception.

  it('serves the GraphiQL explorer with a CSP that permits it', async () => {
    const withExplorer = createCmsApp({
      registry, db, storage: createLocalAdapter(),
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: true, introspection: true },
      resolvers,
    }).app
    const res = await withExplorer.fetch(
      new Request('http://local/graphql', {
        method: 'GET',
        headers: { accept: 'text/html' },
      })
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const csp = res.headers.get('Content-Security-Policy') ?? ''
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https://unpkg.com")
    expect(csp).toContain("style-src 'self' 'unsafe-inline' https://unpkg.com")
  })

  it('keeps the strict CSP on /graphql when graphiql is disabled', async () => {
    const noExplorer = createCmsApp({
      registry, db, storage: createLocalAdapter(),
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
      resolvers,
    }).app
    const res = await noExplorer.fetch(
      new Request('http://local/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ gqlposts { meta { total } } }' }),
      })
    )
    const csp = res.headers.get('Content-Security-Policy') ?? ''
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toContain('unpkg.com')
  })
})

// A GraphQL type-name collision (two schemas whose machine-name segments both
// map to the same PascalCase GraphQL type name) makes `buildGraphQLSchema`
// throw synchronously. app.ts builds each mounted version's schema inside its
// own try/catch, so that throw is caught right there and turned into a 500 for
// just that mount — it never reaches (let alone rejects) the shared `ready`
// promise from the dynamic `import('./graphql/handler.js')`. Node's process
// survival therefore doesn't depend on this suite's registry having only one
// version: with a single unversioned pass (no `versions` option here), this
// proves the same per-mount containment collapses to the original guarantee —
// the process survives and /graphql answers with a 500 envelope.
describe('graphql schema-init failure', () => {
  const DUP_CONTENT: ParsedContentType = {
    ...POST,
    name: 'content--dup',
    // Strip the reference/programmatic fields added for the relation and
    // programmatic-field tests above — this suite's registry has no resolver
    // map and no 'content--gqlauthor' type, and only cares about the type-name
    // collision below, not field resolution.
    fields: [POST.fields[0]!],
    db: { table_name: TABLE, junction_tables: [] },
  }
  const DUP_TAXONOMY: ParsedTaxonomyType = {
    schema_type: 'taxonomy-type',
    name: 'taxonomy--dup',
    label: 'Dup',
    source_file: 't.yml',
    system_fields: [
      { name: 'id', db_type: 'uuid', primary_key: true, nullable: false },
      { name: 'slug', db_type: 'varchar', nullable: false },
    ],
    fields: [],
    db: { table_name: TABLE, junction_tables: [] },
  }

  const collidingRegistry: SchemaRegistry = {
    routes: { base_paths: [] },
    roles: { roles: SYSTEM_ROLES, valid_permissions: [] },
    schemas: {},
    content_types: { 'content--dup': DUP_CONTENT },
    paragraph_types: {},
    // Both 'content--dup' and 'taxonomy--dup' produce the GraphQL type name
    // 'Dup' — this is the collision buildGraphQLSchema rejects on.
    taxonomy_types: { 'taxonomy--dup': DUP_TAXONOMY },
    enum_types: {},
    all_schemas: [],
  }

  it('returns 500 instead of crashing the process when schema build throws', async () => {
    // createCmsApp writes the collision diagnostic to stderr. Captured rather
    // than left to print: an unexplained "✗ GraphQL schema failed to initialize"
    // in a green run reads as a broken suite. Asserted below, so silencing it
    // costs no coverage.
    const stderrWrites: string[] = []
    const writeSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: unknown) => {
        stderrWrites.push(String(chunk))
        return true
      })

    let res: Response
    try {
      const built = createCmsApp({
        registry: collidingRegistry,
        db,
        storage: createLocalAdapter(),
        graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
      })

      res = await built.app.fetch(
        new Request('http://local/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: '{ __typename }' }),
        })
      )
    } finally {
      // In a finally: this file has no restoreAllMocks hook, so an early throw
      // would leave process.stderr.write mocked and silence the rest of the run.
      writeSpy.mockRestore()
    }

    expect(res.status).toBe(500)
    const body = (await res.json()) as { ok: boolean; error: { code: string; message: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('GRAPHQL_INIT_FAILED')

    // The operator still has to be told why /graphql is dead, and which two
    // schemas collided.
    const diagnostic = stderrWrites.join('')
    expect(diagnostic).toContain('GraphQL schema failed to initialize')
    expect(diagnostic).toContain('content--dup')
    expect(diagnostic).toContain('taxonomy--dup')
  })
})

// The suite above proves a schema-build failure survives the process with a
// SINGLE unversioned pass (no `versions` option) — which the comment on that
// describe block admits "collapses to the original guarantee." It says
// nothing about containment ACROSS live versions, which is the actual spec
// requirement: "One version's schema failing to build leaves the others
// serving." This suite exercises that directly, with a version model where
// only v1's projection is broken.
describe('graphql — a broken version does not take the others down', () => {
  // `2legit` is not a valid GraphQL name (leading digit) — toCamelCase leaves
  // it untouched, so buildGraphQLSchema throws while building v1's schema
  // specifically. v3's projection is otherwise identical to TWO_LIVE_MODEL's.
  const BROKEN_V1_MODEL: BakedVersionModel = {
    current: 'v3',
    live: ['v1', 'v3'],
    projections: {
      v1: {
        version: 'v1',
        types: {
          [GQLPOST]: {
            fields: [
              { column_name: 'blog_title', exposed_as: '2legit', required: true },
              { column_name: 'author_id', exposed_as: 'author', required: false },
              { column_name: 'hero', exposed_as: 'hero', required: false },
            ],
          },
        },
      },
      v3: {
        version: 'v3',
        types: {
          [GQLPOST]: {
            fields: [
              { column_name: 'blog_title', exposed_as: 'blog_title', required: true },
              { column_name: 'author_id', exposed_as: 'writer', required: false },
              { column_name: 'hero', exposed_as: 'hero', required: false },
            ],
          },
        },
      },
    },
  }

  it("one version's schema failing to build leaves the others serving", async () => {
    // createCmsApp writes a per-mount diagnostic to stderr for the broken
    // version. Captured for the same reason as the suite above: an
    // unexplained "✗ GraphQL schema failed to initialize" in a green run
    // reads as a broken suite.
    const stderrWrites: string[] = []
    const writeSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: unknown) => {
        stderrWrites.push(String(chunk))
        return true
      })

    let brokenRes: Response
    let liveRes: Response
    let unversionedRes: Response
    try {
      const app = makeGraphqlApp(BROKEN_V1_MODEL)
      brokenRes = await gqlPost(app, '/graphql/v1')
      liveRes = await gqlPost(app, '/graphql/v3')
      unversionedRes = await gqlPost(app, '/graphql')
    } finally {
      writeSpy.mockRestore()
    }

    // The broken version's OWN endpoint answers 500, in the REST-style
    // envelope this early-init failure uses (not the GraphQL error shape —
    // there is no schema to run a GraphQL error through yet).
    expect(brokenRes.status).toBe(500)
    const brokenBody = (await brokenRes.json()) as { ok: boolean; error: { code: string } }
    expect(brokenBody.ok).toBe(false)
    expect(brokenBody.error.code).toBe('GRAPHQL_INIT_FAILED')

    // Another live version, and the unversioned pass, still serve — the
    // per-mount try/catch in app.ts must not let v1's throw reject the
    // shared `ready` promise every mount awaits.
    expect(liveRes.status).toBe(200)
    const liveBody = (await liveRes.json()) as { data?: { __typename?: string } }
    expect(liveBody.data?.__typename).toBe('Query')

    expect(unversionedRes.status).toBe(200)
    const unversionedBody = (await unversionedRes.json()) as { data?: { __typename?: string } }
    expect(unversionedBody.data?.__typename).toBe('Query')

    // The operator still has to be told WHICH mount is dead.
    const diagnostic = stderrWrites.join('')
    expect(diagnostic).toContain('GraphQL schema failed to initialize')
    expect(diagnostic).toContain('/graphql/v1')
  })
})

describe('graphql — one endpoint per live version', () => {
  it('serves /graphql/v1 and /graphql/v3 when a version model is configured', async () => {
    const app = makeGraphqlApp(TWO_LIVE_MODEL)

    for (const path of ['/graphql/v1', '/graphql/v3', '/graphql']) {
      const res = await app.fetch(new Request(`http://local${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ __typename }' }),
      }))
      expect(res.status, path).toBe(200)
      const body = (await res.json()) as { data?: { __typename?: string } }
      expect(body.data?.__typename, path).toBe('Query')
    }
  })

  // `{ __typename }` above only pins ROUTING — it says nothing about which
  // projection each mount actually built from. An implementation that reads
  // `model.projections[model.current]` on every pass (always serving
  // current's schema, regardless of which endpoint was hit) would satisfy
  // every assertion above while defeating the entire point of this task, so
  // this test reads each endpoint's OWN schema via introspection instead.
  it("serves each endpoint's OWN projection, not current's on every mount", async () => {
    const app = makeGraphqlApp(TWO_LIVE_MODEL)

    type IntrospectedField = { name: string; deprecationReason: string | null }
    async function fieldsOf(path: string): Promise<IntrospectedField[]> {
      const res = await app.fetch(new Request(`http://local${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: '{ __type(name: "Gqlpost") { fields(includeDeprecated: true) { name deprecationReason } } }',
        }),
      }))
      const body = (await res.json()) as { data?: { __type?: { fields?: IntrospectedField[] } } }
      return body.data?.__type?.fields ?? []
    }

    // v1's projection exposes `author_id` under its OLD label 'author' — a
    // regular (non-deprecated) query would never even see it, since
    // buildVersionView marks it deprecated. `includeDeprecated: true` is what
    // makes it visible here.
    const v1Fields = await fieldsOf('/graphql/v1')
    const v1Author = v1Fields.find((f) => f.name === 'author')
    expect(v1Author?.deprecationReason).toBe("Renamed to 'writer' in v3.")
    expect(v1Fields.some((f) => f.name === 'writer')).toBe(false)

    // v3 (current) and the unversioned pass both build at
    // `projectionVersion: model.current` — same projection, same schema — so
    // both must show the RENAMED label and no trace of v1's, proving the
    // divergence above came from /graphql/v1 reading its OWN projection
    // rather than every mount reading current's.
    for (const path of ['/graphql/v3', '/graphql']) {
      const fields = await fieldsOf(path)
      const writer = fields.find((f) => f.name === 'writer')
      // `writer` must actually be PRESENT here — asserting only
      // `?? null` on a possibly-absent field would also pass if the mount
      // exposed neither `writer` nor `author`, which proves nothing about the
      // rename actually taking effect on this mount.
      expect(writer, path).toBeDefined()
      expect(writer?.deprecationReason ?? null, path).toBeNull()
      expect(fields.some((f) => f.name === 'author'), path).toBe(false)
    }
  })

  it('registers no version segments when no version model is configured', async () => {
    const app = makeGraphqlApp(undefined)

    const res = await app.fetch(new Request('http://local/graphql/v1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ __typename }' }),
    }))
    // No versioned endpoint and no catch-all — the app simply has no route.
    expect(res.status).toBe(404)

    const unversioned = await app.fetch(new Request('http://local/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ __typename }' }),
    }))
    expect(unversioned.status).toBe(200)
  })

  it('relaxes the CSP on a versioned endpoint too, when graphiql is enabled', async () => {
    const built = createCmsApp({
      registry,
      db,
      storage: createLocalAdapter(),
      versions: TWO_LIVE_MODEL,
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: true, introspection: true },
      resolvers,
    })

    const res = await built.app.fetch(new Request('http://local/graphql/v1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ __typename }' }),
    }))

    // Assert the strong `script-src` directive, not just `'unsafe-inline'` —
    // the STRICT policy's own `style-src` already contains `'unsafe-inline'`
    // (security-headers.ts's `csp`), so a bare `toContain("'unsafe-inline'")`
    // would pass even under the old exact-path comparison this test exists to
    // guard against. Mirrors the existing GraphiQL CSP test in this file
    // (`graphql.integration.test.ts:415`), rather than inventing a new bar.
    expect(res.headers.get('content-security-policy')).toContain(
      "script-src 'self' 'unsafe-inline' https://unpkg.com"
    )
  })
})

async function gqlPost(app: ReturnType<typeof makeGraphqlApp>, path: string) {
  return app.fetch(new Request(`http://local${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '{ __typename }' }),
  }))
}

describe('graphql — non-live versions', () => {
  it('reports a retired version as a GraphQL error', async () => {
    // v2 was cut and later retired: it is below current and absent from live.
    const res = await gqlPost(makeGraphqlApp(TWO_LIVE_MODEL), '/graphql/v2')
    const body = await res.json()

    // 200, not REST's 410: a GraphQL client surfaces `errors` from a 200 as
    // readable GraphQL errors but a 4xx as an opaque network error — the
    // deliberate divergence this task exists to lock in.
    expect(res.status).toBe(200)
    expect(body.errors).toBeDefined()
    expect(body.errors[0].extensions.code).toBe('VERSION_RETIRED')
    expect(body.errors[0].message).toContain('v2')
    expect(body.errors[0].message).toContain('v1, v3')
    expect(body.errors[0].extensions.current).toBe('v3')
    expect(body.errors[0].extensions.live).toEqual(['v1', 'v3'])
    // No `ok` envelope — a GraphQL client would not parse it.
    expect(body.ok).toBeUndefined()
  })

  it('reports a version that was never cut as unknown', async () => {
    const res = await gqlPost(makeGraphqlApp(TWO_LIVE_MODEL), '/graphql/v9')
    const body = await res.json()

    // Same 200-not-4xx divergence as the retired case above.
    expect(res.status).toBe(200)
    expect(body.errors[0].extensions.code).toBe('VERSION_UNKNOWN')
  })

  it('falls through for a segment that is not version-shaped', async () => {
    // Nothing else lives under /graphql today, but the guard must not claim a
    // non-version segment — the same order-independence the REST catch-all
    // gives an unmatched path such as /api/media/:id.
    const res = await gqlPost(makeGraphqlApp(TWO_LIVE_MODEL), '/graphql/playground')
    expect(res.status).toBe(404)
    const text = await res.text()
    expect(text).not.toContain('VERSION_UNKNOWN')
    expect(text).not.toContain('VERSION_RETIRED')
  })
})

describe('graphql — deprecation headers', () => {
  it('marks an older live version deprecated and names its successor', async () => {
    const res = await gqlPost(makeGraphqlApp(TWO_LIVE_MODEL), '/graphql/v1')

    expect(res.status).toBe(200)
    expect(res.headers.get('deprecation')).toBe('true')
    expect(res.headers.get('link')).toBe('</graphql/v3>; rel="successor-version"')
  })

  it("sends no deprecation headers on the current version's own endpoint", async () => {
    const res = await gqlPost(makeGraphqlApp(TWO_LIVE_MODEL), '/graphql/v3')
    expect(res.headers.get('deprecation')).toBeNull()
  })

  it('warns that the unversioned endpoint floats, once more than one version is live', async () => {
    const res = await gqlPost(makeGraphqlApp(TWO_LIVE_MODEL), '/graphql')
    expect(res.headers.get('deprecation')).toBe('true')
    expect(res.headers.get('warning')).toContain('Pin a version')
  })

  it('stays silent on the unversioned endpoint for a project with one live version', async () => {
    const oneLive: BakedVersionModel = {
      current: 'v1',
      live: ['v1'],
      projections: {
        v1: {
          version: 'v1',
          types: {
            // Divergence must sit on author_id/author, NOT blog_title. A
            // projection that exposes column `blog_title` under any label
            // other than `blog_title` trips buildFieldKeyMap's collision
            // check, because content--gqlpost's field NAME equals that column
            // — see the ledger's Task 7 ruling. author_id never collides,
            // since the registry names that field `author`.
            [GQLPOST]: {
              fields: [{ column_name: 'author_id', exposed_as: 'author', required: false }],
            },
          },
        },
      },
    }
    const res = await gqlPost(makeGraphqlApp(oneLive), '/graphql')
    expect(res.headers.get('deprecation')).toBeNull()
  })
})
