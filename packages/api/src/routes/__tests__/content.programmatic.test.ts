import { describe, it, expect, vi } from 'vitest'
import { Hono } from 'hono'
import { programmaticField } from '@bobbykim/manguito-cms-core'
import type {
  ContentRepository,
  ParsedContentType,
  SchemaRegistry,
  PaginatedResult,
} from '@bobbykim/manguito-cms-core'
import { registerPublicContentRoutes, pickProgrammatic } from '../content'
import { createProgrammaticResolver, resolverKey } from '../../programmatic/resolve'
import { createFieldKeyMap, createFieldKeyMapFromProjection } from '../../field-keys'
import { buildProjectors } from '../../projector'
import { createVersionedPaths } from '../../paths'

// ─── Fixtures ────────────────────────────────────────────────────────────────

const BLOG: ParsedContentType = {
  schema_type: 'content-type',
  name: 'content--blog_post',
  label: 'Blog Post',
  source_file: 'x.json',
  only_one: false,
  default_base_path: 'blog',
  system_fields: [
    { name: 'id', db_type: 'uuid', primary_key: true, nullable: false },
    { name: 'slug', db_type: 'varchar', nullable: false },
    { name: 'published', db_type: 'boolean', default: 'false', nullable: false },
    { name: 'created_at', db_type: 'timestamp', nullable: false },
    { name: 'updated_at', db_type: 'timestamp', nullable: false },
  ],
  fields: [
    {
      name: 'title',
      label: 'Title',
      field_type: 'text/plain',
      required: true,
      nullable: false,
      order: 0,
      validation: { required: true },
      db_column: { column_name: 'title', column_type: 'varchar', nullable: false },
      ui_component: { component: 'text-input' },
    },
    {
      name: 'summary',
      label: 'Summary',
      field_type: 'programmatic',
      required: false,
      nullable: true,
      order: 1,
      validation: { required: false },
      db_column: null,
      ui_component: { component: 'computed-display' },
    },
    {
      name: 'live',
      label: 'Live',
      field_type: 'programmatic',
      required: false,
      nullable: true,
      order: 2,
      validation: { required: false },
      db_column: null,
      ui_component: { component: 'computed-display' },
    },
    {
      name: 'batched',
      label: 'Batched',
      field_type: 'programmatic',
      required: false,
      nullable: true,
      order: 3,
      validation: { required: false },
      db_column: null,
      ui_component: { component: 'computed-display' },
    },
  ],
  ui: { tabs: [] },
  db: { table_name: 'content_blog_post', junction_tables: [] },
  api: { default_base_path: 'blog', http_methods: ['GET'] },
}

const REGISTRY: SchemaRegistry = {
  routes: { base_paths: [] },
  roles: { roles: [], valid_permissions: [] },
  schemas: {},
  content_types: { 'content--blog_post': BLOG },
  paragraph_types: {},
  taxonomy_types: {},
  enum_types: {},
  all_schemas: [],
}

function makePage(rows: Record<string, unknown>[]): PaginatedResult<unknown> {
  return {
    ok: true,
    data: rows,
    meta: {
      total: rows.length,
      page: 1,
      per_page: 10,
      total_pages: 1,
      has_next: false,
      has_prev: false,
    },
  }
}

function repoWith(rows: Record<string, unknown>[]): ContentRepository<unknown> {
  return {
    findMany: async () => makePage(rows),
    findOne: async (id: string) => rows.find((r) => r['id'] === id) ?? null,
    findBySlug: async (slug: string) => rows.find((r) => r['slug'] === slug) ?? null,
    findAll: async () => rows,
    create: async () => {
      throw new Error('unused')
    },
    update: async () => {
      throw new Error('unused')
    },
    delete: async () => {
      throw new Error('unused')
    },
  }
}

const PROJECTORS = buildProjectors(REGISTRY, { 'content--blog_post': createFieldKeyMap(BLOG.fields) })

// The same schema after a Stage 2 rename: `title` is still the public label but
// its storage column stayed `blog_title`. A resolver's `ctx.get('title')` must
// keep working — docs/programmatic-fields.md documents ctx.get as taking the
// schema field name, and this is a public extension API.
const DIVERGENT_BLOG: ParsedContentType = {
  ...BLOG,
  fields: BLOG.fields.map((f) =>
    f.name === 'title'
      ? {
          ...f,
          db_column: { column_name: 'blog_title', column_type: 'varchar', nullable: false },
        }
      : f
  ),
}

const DIVERGENT_REGISTRY: SchemaRegistry = {
  ...REGISTRY,
  content_types: { 'content--blog_post': DIVERGENT_BLOG },
}

const DIVERGENT_PROJECTORS = buildProjectors(DIVERGENT_REGISTRY, {
  'content--blog_post': createFieldKeyMap(DIVERGENT_BLOG.fields),
})

function resolverFor() {
  const summary = programmaticField(
    { schema: 'content--blog_post', field: 'summary' },
    (ctx) => `S:${ctx.get('title')}`
  )
  const live = programmaticField(
    { schema: 'content--blog_post', field: 'live', on_list: true },
    () => 'L'
  )
  const map = new Map([
    [resolverKey('content--blog_post', 'summary'), summary],
    [resolverKey('content--blog_post', 'live'), live],
  ])
  return createProgrammaticResolver(map)
}

// Same two resolvers, but the on_list one also reads through ctx.get() so the
// list path is covered as well as the detail path.
function divergentResolverFor() {
  const summary = programmaticField(
    { schema: 'content--blog_post', field: 'summary' },
    (ctx) => `S:${ctx.get('title')}`
  )
  const live = programmaticField(
    { schema: 'content--blog_post', field: 'live', on_list: true },
    (ctx) => `L:${ctx.get('title')}`
  )
  const map = new Map([
    [resolverKey('content--blog_post', 'summary'), summary],
    [resolverKey('content--blog_post', 'live'), live],
  ])
  return createProgrammaticResolver(map)
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('programmatic resolution in public routes', () => {
  it('resolves all programmatic fields on a detail read', async () => {
    const app = new Hono()
    const rows = [{ id: '1', slug: 'a', title: 'Hi', published: true }]
    registerPublicContentRoutes(
      app,
      REGISTRY,
      { 'content--blog_post': repoWith(rows) },
      PROJECTORS,
      createVersionedPaths('/api', null),
      undefined,
      resolverFor()
    )
    const res = await app.request('/api/blog/a')
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data['summary']).toBe('S:Hi')
    expect(body.data['live']).toBe('L')
  })

  it('resolves only on_list fields on a list read', async () => {
    const app = new Hono()
    const rows = [{ id: '1', slug: 'a', title: 'Hi', published: true }]
    registerPublicContentRoutes(
      app,
      REGISTRY,
      { 'content--blog_post': repoWith(rows) },
      PROJECTORS,
      createVersionedPaths('/api', null),
      undefined,
      resolverFor()
    )
    const res = await app.request('/api/blog')
    const body = (await res.json()) as { ok: boolean; data: Record<string, unknown>[]; meta: unknown }
    expect(body.ok).toBe(true)
    expect(body.data[0]?.['live']).toBe('L')
    expect(body.data[0]?.['summary']).toBeUndefined()
    expect(body.meta).toEqual({
      total: 1,
      page: 1,
      per_page: 10,
      total_pages: 1,
      has_next: false,
      has_prev: false,
    })
  })

  it('rejects a filter on a programmatic field with 400', async () => {
    const app = new Hono()
    registerPublicContentRoutes(
      app,
      REGISTRY,
      { 'content--blog_post': repoWith([]) },
      PROJECTORS,
      createVersionedPaths('/api', null),
      undefined,
      resolverFor()
    )
    const res = await app.request('/api/blog?filter[summary]=x')
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('INVALID_FILTER_FIELD')
  })
})

describe('batch programmatic field on a list', () => {
  it('resolves a batch field on a list with one fetch', async () => {
    const fetch = vi.fn(async (records: readonly Record<string, unknown>[]) =>
      records.map((r) => ({ key: r['slug'], upper: String(r['slug']).toUpperCase() })),
    )
    const batched = programmaticField(
      {
        schema: 'content--blog_post',
        field: 'batched',
        on_list: true,
        batch: { fetch, match: { field: 'slug', key: 'key' }, map: (u) => u['upper'] as string },
      },
      undefined,
    )
    const resolver = createProgrammaticResolver(
      new Map([[resolverKey('content--blog_post', 'batched'), batched]]),
    )
    const app = new Hono()
    const rows = [
      { id: '1', slug: 'a', title: 'A', published: true },
      { id: '2', slug: 'b', title: 'B', published: true },
    ]
    registerPublicContentRoutes(
      app,
      REGISTRY,
      { 'content--blog_post': repoWith(rows) },
      PROJECTORS,
      createVersionedPaths('/api', null),
      undefined,
      resolver,
    )
    const res = await app.request('/api/blog')
    const body = (await res.json()) as { data: Record<string, unknown>[] }
    expect(body.data.map((d) => d['batched'])).toEqual(['A', 'B'])
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('programmatic resolution with a divergent field label', () => {
  it('lets ctx.get(label) read a value stored under a different column (detail)', async () => {
    const app = new Hono()
    const rows = [{ id: '1', slug: 'a', blog_title: 'Hi', published: true }]
    registerPublicContentRoutes(
      app,
      DIVERGENT_REGISTRY,
      { 'content--blog_post': repoWith(rows) },
      DIVERGENT_PROJECTORS,
      createVersionedPaths('/api', null),
      undefined,
      divergentResolverFor()
    )
    const res = await app.request('/api/blog/a')
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data['summary']).toBe('S:Hi')
    // Exactly one mapping: the response speaks the label and never the column.
    expect(body.data['title']).toBe('Hi')
    expect(body.data).not.toHaveProperty('blog_title')
  })

  it('lets ctx.get(label) read a value stored under a different column (list)', async () => {
    const app = new Hono()
    const rows = [{ id: '1', slug: 'a', blog_title: 'Hi', published: true }]
    registerPublicContentRoutes(
      app,
      DIVERGENT_REGISTRY,
      { 'content--blog_post': repoWith(rows) },
      DIVERGENT_PROJECTORS,
      createVersionedPaths('/api', null),
      undefined,
      divergentResolverFor()
    )
    const res = await app.request('/api/blog')
    const body = (await res.json()) as { data: Record<string, unknown>[] }
    expect(body.data[0]?.['live']).toBe('L:Hi')
    expect(body.data[0]?.['title']).toBe('Hi')
    expect(body.data[0]).not.toHaveProperty('blog_title')
  })
})

describe('programmatic resolution on an older version (#4)', () => {
  // v1 exposes column blog_title as `legacy_title`; current calls it `title`.
  // The resolver is written against current, as every resolver is.
  const V1_PROJECTORS = buildProjectors(DIVERGENT_REGISTRY, {
    'content--blog_post': createFieldKeyMapFromProjection(
      { fields: [{ column_name: 'blog_title', exposed_as: 'legacy_title' }] },
      DIVERGENT_BLOG.fields
    ),
  })
  const rows = [{ id: '1', slug: 'a', blog_title: 'Hi', published: true }]

  function v1App(): Hono {
    const app = new Hono()
    registerPublicContentRoutes(
      app,
      DIVERGENT_REGISTRY,
      { 'content--blog_post': repoWith(rows) },
      V1_PROJECTORS,
      createVersionedPaths('/api', 'v1'),
      undefined,
      divergentResolverFor(),
      DIVERGENT_PROJECTORS
    )
    return app
  }

  it("hands the resolver current's labels while the response speaks v1's (detail)", async () => {
    // MUTATION: pass V1_PROJECTORS as the resolver's projectors. The resolver
    // then reads a v1-labelled record and returns 'S:undefined'.
    // A second MUTATION: merge the whole resolved record rather than only its
    // programmatic keys. Current's `title` then leaks into v1's response, and
    // the exact toEqual catches it.
    const res = await v1App().request('/api/v1/blog/a')
    const body = (await res.json()) as { data: Record<string, unknown> }

    expect(body.data).toEqual({
      id: '1', slug: 'a', published: true, legacy_title: 'Hi', summary: 'S:Hi', live: 'L:Hi',
    })
  })

  it("hands the resolver current's labels on the list route too", async () => {
    // The list path has its own call site. MUTATION: convert only the item sites.
    const res = await v1App().request('/api/v1/blog')
    const body = (await res.json()) as { data: Record<string, unknown>[] }

    expect(body.data[0]).toEqual({ id: '1', slug: 'a', published: true, legacy_title: 'Hi', live: 'L:Hi' })
  })
})

describe('pickProgrammatic', () => {
  it('leaves out a skipped field named constructor', () => {
    // MUTATION: keep `name in resolved`. The inherited Object.prototype.constructor
    // is then picked as the field's value. JSON drops a function, so no route
    // response shows it; the picked object does.
    const resolved = { live: 'L' }
    expect(pickProgrammatic(resolved, ['live', 'constructor'])).toEqual({ live: 'L' })
    expect(Object.hasOwn(pickProgrammatic(resolved, ['constructor']), 'constructor')).toBe(false)
  })
})
