import { describe, it, expect } from 'vitest'
import { Hono } from 'hono'
import { programmaticField, z } from '@bobbykim/manguito-cms-core'
import type {
  ContentRepository,
  ParsedField,
  ProgrammaticFieldDefinition,
  SchemaRegistry,
} from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createGraphQLHandler, type ResolvedGraphQLOptions } from '../handler'
import { createFieldKeyMap } from '../../field-keys'
import { createProgrammaticResolver, resolverKey } from '../../programmatic/resolve'
import { createLocalAdapter } from '../../storage/adapters/local'

// Drives programmatic fields through the shipped handler with a REAL
// programmatic resolver, so batching, on_list gating and the warnings plugin
// are exercised end to end. Repositories are fakes (see handler.test.ts).

const SCHEMA = 'content--post'

type Row = Record<string, unknown>

function programmaticSchemaField(name: string, order: number): ParsedField {
  return {
    name,
    label: name,
    field_type: 'programmatic',
    required: false,
    nullable: true,
    order,
    validation: { required: false },
    db_column: null,
    ui_component: { component: 'computed-display' },
  } as ParsedField
}

const titleField = {
  name: 'blog_title',
  label: 'T',
  field_type: 'text/plain',
  required: true,
  db_column: { column_name: 'blog_title', column_type: 'varchar', nullable: false },
  ui_component: { component: 'text-input' },
} as unknown as ParsedField

function postRows(ids: string[]): Row[] {
  return ids.map((id, i) => ({
    id,
    slug: `s${i}`,
    published: true,
    blog_title: `Title ${i}`,
    created_at: new Date(),
    updated_at: new Date(),
  }))
}

const options: ResolvedGraphQLOptions = {
  enabled: true,
  maxDepth: 8,
  maxComplexity: 1000,
  graphiql: false,
  introspection: true,
}

// One programmatic schema field per definition, so the schema always matches
// the resolver map (createCmsApp's startup binding check, by construction).
function buildApp(defs: ProgrammaticFieldDefinition[], rows: Row[]): Hono {
  const fields = [titleField, ...defs.map((d, i) => programmaticSchemaField(d.field, i + 1))]
  const registry = {
    content_types: {
      [SCHEMA]: {
        schema_type: 'content-type',
        name: SCHEMA,
        label: 'Post',
        only_one: false,
        fields,
        system_fields: [],
      },
    },
    taxonomy_types: {},
    paragraph_types: {},
    enum_types: {},
  } as unknown as SchemaRegistry
  const repo = {
    findMany: async () => ({
      ok: true,
      // Fresh objects per request, as a real repository returns.
      data: rows.map((r) => ({ ...r })),
      meta: { total: rows.length, page: 1, per_page: 100, total_pages: 1, has_next: false, has_prev: false },
    }),
    findBySlug: async (slug: string) => {
      const row = rows.find((r) => r['slug'] === slug)
      return row ? { ...row } : null
    },
  } as unknown as ContentRepository<unknown>
  const resolver = createProgrammaticResolver(
    new Map(defs.map((d) => [resolverKey(d.schema, d.field), d])),
    { onError: () => {} }
  )
  const handler = createGraphQLHandler(
    registry,
    { [SCHEMA]: repo },
    { [SCHEMA]: createFieldKeyMap(fields) },
    resolver,
    // No relation or media field is selected, so the db is never touched.
    {} as unknown as DrizzlePostgresInstance,
    createLocalAdapter(),
    options
  )
  const app = new Hono()
  app.all('/graphql', handler)
  return app
}

// `any`: these tests read arbitrary GraphQL response shapes.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function post(app: Hono, query: string): Promise<any> {
  const res = await app.request('/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  })
  return res.json()
}

const externalPostReturns = z.object({ author: z.object({ name: z.string() }) })

// A batch-only typed field: the upstream endpoint returns every post keyed by `_id`.
function batchExternalPost(calls: Array<readonly Record<string, unknown>[]>, onList = true) {
  return programmaticField({
    schema: SCHEMA,
    field: 'external_post',
    on_list: onList,
    returns: externalPostReturns,
    batch: {
      fetch: (records) => {
        calls.push(records)
        return records.map((r) => ({ _id: r['id'], author: { name: `Author ${String(r['id'])}` } }))
      },
      match: { field: 'id', key: '_id' },
    },
  })
}

function countingField(field: string, counter: { n: number }, onList?: boolean) {
  return programmaticField(
    { schema: SCHEMA, field, ...(onList === undefined ? {} : { on_list: onList }) },
    () => {
      counter.n++
      return 5
    }
  )
}

const LIST_EXTERNAL = '{ posts { data { externalPost { author { name } } } } }'
const LIST_READING = '{ posts { data { readingTime } } }'

describe('GraphQL programmatic fields — batching', () => {
  it('fetches a batch field once for a whole list', async () => {
    const calls: Array<readonly Record<string, unknown>[]> = []
    const app = buildApp([batchExternalPost(calls)], postRows(['1', '2', '3']))

    const body = await post(app, LIST_EXTERNAL)

    expect(body.errors).toBeUndefined()
    expect(body.data.posts.data.map((d: { externalPost: { author: { name: string } } }) => d.externalPost.author.name))
      .toEqual(['Author 1', 'Author 2', 'Author 3'])
    // MUTATION: load per row (mode 'item' per record) → fetch called 3 times.
    expect(calls).toHaveLength(1)
    expect(calls[0]!.map((r) => r['id'])).toEqual(['1', '2', '3'])
  })

  it('fetches once when two list rows share an id', async () => {
    const calls: Array<readonly Record<string, unknown>[]> = []
    const app = buildApp([batchExternalPost(calls)], postRows(['1', '1', '2']))

    const body = await post(app, LIST_EXTERNAL)

    expect(body.errors).toBeUndefined()
    expect(body.data.posts.data.map((d: { externalPost: { author: { name: string } } }) => d.externalPost.author.name))
      .toEqual(['Author 1', 'Author 1', 'Author 2'])
    expect(calls).toHaveLength(1)
  })

  it('does not run an unselected programmatic field', async () => {
    const reading = { n: 0 }
    const words = { n: 0 }
    const app = buildApp(
      [countingField('reading_time', reading), countingField('word_count', words)],
      postRows(['1'])
    )

    const body = await post(app, '{ post(slug: "s0") { readingTime } }')

    expect(body.errors).toBeUndefined()
    expect(body.data.post.readingTime).toBe(5)
    expect(reading.n).toBe(1)
    // MUTATION: keep resolveItem (every field on the type per parent) → 1.
    expect(words.n).toBe(0)
  })

  it('selects inside a typed value', async () => {
    const app = buildApp(
      [
        programmaticField(
          { schema: SCHEMA, field: 'external_post', on_list: true, returns: externalPostReturns },
          (ctx) => ({ author: { name: `Nested ${String(ctx.get('id'))}` } })
        ),
      ],
      postRows(['1', '2'])
    )

    const body = await post(app, LIST_EXTERNAL)

    expect(body.errors).toBeUndefined()
    expect(body.data.posts.data[0].externalPost.author.name).toBe('Nested 1')
    expect(body.data.posts.data[1].externalPost.author.name).toBe('Nested 2')
  })

  it('caps per-item resolution at 10 in flight in a list', async () => {
    let inFlight = 0
    let peak = 0
    const app = buildApp(
      [
        programmaticField({ schema: SCHEMA, field: 'reading_time', on_list: true }, async () => {
          inFlight++
          peak = Math.max(peak, inFlight)
          await new Promise((r) => setTimeout(r, 5))
          inFlight--
          return 5
        }),
      ],
      postRows(Array.from({ length: 25 }, (_, i) => String(i + 1)))
    )

    const body = await post(app, LIST_READING)

    expect(body.errors).toBeUndefined()
    expect(body.data.posts.data).toHaveLength(25)
    expect(body.data.posts.data.every((d: { readingTime: unknown }) => d.readingTime === 5)).toBe(true)
    // MUTATION: one load per row (no shared pool) → all 25 in flight at once.
    expect(peak).toBe(10)
  })
})

// A field with BOTH resolve and batch: a single item takes the per-item
// resolver, a list takes one batch.fetch (the spec's "Which resolver runs where").
describe('GraphQL programmatic fields — item vs list mode', () => {
  function bothField(counts: { resolve: number; fetch: number }) {
    return programmaticField(
      {
        schema: SCHEMA,
        field: 'reading_time',
        on_list: true,
        batch: {
          fetch: (records) => {
            counts.fetch++
            return records.map((r) => ({ _id: r['id'], minutes: 9 }))
          },
          match: { field: 'id', key: '_id' },
          map: (upstream) => upstream['minutes'] as number,
        },
      },
      () => {
        counts.resolve++
        return 5
      }
    )
  }

  it('uses resolve, never fetch, on a single-item query', async () => {
    const counts = { resolve: 0, fetch: 0 }
    const app = buildApp([bothField(counts)], postRows(['1', '2']))

    const body = await post(app, '{ post(slug: "s0") { readingTime } }')

    expect(body.errors).toBeUndefined()
    expect(body.data.post.readingTime).toBe(5)
    // MUTATION: always pass 'list', or drop singleRoots.add(record) → fetch runs.
    expect(counts).toEqual({ resolve: 1, fetch: 0 })
  })

  it('uses one fetch, never resolve, for a list', async () => {
    const counts = { resolve: 0, fetch: 0 }
    const app = buildApp([bothField(counts)], postRows(['1', '2', '3']))

    const body = await post(app, LIST_READING)

    expect(body.errors).toBeUndefined()
    expect(body.data.posts.data).toEqual([{ readingTime: 9 }, { readingTime: 9 }, { readingTime: 9 }])
    expect(counts).toEqual({ resolve: 0, fetch: 1 })
  })

  it('uses resolve per root, never fetch, for two aliased single-item queries', async () => {
    const counts = { resolve: 0, fetch: 0 }
    const app = buildApp([bothField(counts)], postRows(['1', '2']))

    const body = await post(
      app,
      '{ a: post(slug: "s0") { readingTime } b: post(slug: "s1") { readingTime } }'
    )

    expect(body.errors).toBeUndefined()
    expect(body.data.a.readingTime).toBe(5)
    expect(body.data.b.readingTime).toBe(5)
    // MUTATION: `keys.length === 1 && …` → both roots share one batch, run
    // in 'list' mode and call fetch.
    expect(counts).toEqual({ resolve: 2, fetch: 0 })
  })

  it('keeps a single-item root on resolve when a list selects the same field in one request', async () => {
    const counts = { resolve: 0, fetch: 0 }
    const app = buildApp([bothField(counts)], postRows(['1', '2']))

    const body = await post(app, '{ post(slug: "s0") { readingTime } posts { data { readingTime } } }')

    expect(body.errors).toBeUndefined()
    expect(body.data.post.readingTime).toBe(5)
    expect(body.data.posts.data).toEqual([{ readingTime: 9 }, { readingTime: 9 }])
    // MUTATION: one mode for the whole batch → the root rides the list's fetch.
    expect(counts).toEqual({ resolve: 1, fetch: 1 })
  })
})

describe('GraphQL programmatic fields — on_list', () => {
  const WARNING = {
    code: 'PROGRAMMATIC_NOT_ON_LIST',
    message: 'Post.readingTime is not resolved in lists. Set on_list: true in its programmaticField to enable it.',
    field: 'Post.readingTime',
  }

  it('returns null and one warning for a list field without on_list', async () => {
    const reading = { n: 0 }
    const app = buildApp([countingField('reading_time', reading)], postRows(['1', '2', '3']))

    const body = await post(app, LIST_READING)

    expect(body.errors).toBeUndefined()
    expect(body.data.posts.data).toEqual([{ readingTime: null }, { readingTime: null }, { readingTime: null }])
    // One per (type, field) per response, never one per row.
    expect(body.extensions.warnings).toEqual([WARNING])
    expect(reading.n).toBe(0)
  })

  it('clears the warning when on_list is set', async () => {
    const reading = { n: 0 }
    const app = buildApp([countingField('reading_time', reading, true)], postRows(['1', '2', '3']))

    const body = await post(app, LIST_READING)

    expect(body.errors).toBeUndefined()
    expect(body.data.posts.data).toEqual([{ readingTime: 5 }, { readingTime: 5 }, { readingTime: 5 }])
    expect(body.extensions?.warnings).toBeUndefined()
  })

  it('resolves a field without on_list on a single-item query', async () => {
    const reading = { n: 0 }
    const app = buildApp([countingField('reading_time', reading)], postRows(['1', '2']))

    const body = await post(app, '{ post(slug: "s1") { readingTime } }')

    expect(body.errors).toBeUndefined()
    expect(body.data.post.readingTime).toBe(5)
    expect(body.extensions?.warnings).toBeUndefined()
  })
})

describe('GraphQL programmatic fields — other single-item roots', () => {
  const TAG_ID = '0b6e7c1e-6f1a-4c55-9d2b-3a7c3c1a2b10'

  // An only_one content type (singleton query) or a taxonomy type (read by
  // id), each with one programmatic field `reading_time` without on_list.
  function buildSingleApp(kind: 'singleton' | 'taxonomy', counter: { n: number }): Hono {
    const schema = kind === 'singleton' ? 'content--home' : 'taxonomy--tag'
    const def = programmaticField({ schema, field: 'reading_time' }, () => {
      counter.n++
      return 5
    })
    const fields = [programmaticSchemaField('reading_time', 1)]
    const row = { id: TAG_ID, slug: 'home', published: true, created_at: new Date(), updated_at: new Date() }
    const type =
      kind === 'singleton'
        ? { schema_type: 'content-type', name: schema, label: 'Home', only_one: true, fields, system_fields: [] }
        : { schema_type: 'taxonomy-type', name: schema, label: 'Tag', fields, system_fields: [] }
    const registry = {
      content_types: kind === 'singleton' ? { [schema]: type } : {},
      taxonomy_types: kind === 'taxonomy' ? { [schema]: type } : {},
      paragraph_types: {},
      enum_types: {},
    } as unknown as SchemaRegistry
    const repo = {
      findMany: async () => ({
        ok: true,
        data: [{ ...row }],
        meta: { total: 1, page: 1, per_page: 1, total_pages: 1, has_next: false, has_prev: false },
      }),
      findOne: async (id: string) => (id === TAG_ID ? { ...row } : null),
    } as unknown as ContentRepository<unknown>
    const resolver = createProgrammaticResolver(new Map([[resolverKey(schema, 'reading_time'), def]]), {
      onError: () => {},
    })
    const handler = createGraphQLHandler(
      registry,
      { [schema]: repo },
      { [schema]: createFieldKeyMap(fields) },
      resolver,
      {} as unknown as DrizzlePostgresInstance,
      createLocalAdapter(),
      options
    )
    const app = new Hono()
    app.all('/graphql', handler)
    return app
  }

  it('resolves a field without on_list on an only_one singleton query', async () => {
    const counter = { n: 0 }
    const body = await post(buildSingleApp('singleton', counter), '{ home { readingTime } }')

    expect(body.errors).toBeUndefined()
    expect(body.data.home.readingTime).toBe(5)
    expect(body.extensions?.warnings).toBeUndefined()
    expect(counter.n).toBe(1)
  })

  it('resolves a field without on_list on a taxonomy read by id', async () => {
    const counter = { n: 0 }
    const body = await post(buildSingleApp('taxonomy', counter), `{ tag(id: "${TAG_ID}") { readingTime } }`)

    expect(body.errors).toBeUndefined()
    expect(body.data.tag.readingTime).toBe(5)
    expect(body.extensions?.warnings).toBeUndefined()
    expect(counter.n).toBe(1)
  })
})
