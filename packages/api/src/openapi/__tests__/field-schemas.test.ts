import { randomUUID } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { OpenAPIHono, createRoute, type z } from '@hono/zod-openapi'
import { buildSchemaRegistry, z as coreZ } from '@bobbykim/manguito-cms-core'
import type { ParsedContentType, ParsedTaxonomyType, SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { makeCardinalityFixture, parseOrThrow } from '../../__tests__/relation-cardinality.fixture'
import {
  errorEnvelope,
  hasSlug,
  listEnvelope,
  mediaItemSchema,
  publicMediaSchema,
  typeResponseSchema,
  writeBodySchema,
  type ResponseShape,
} from '../field-schemas'
import {
  DECIMAL_LIMIT,
  INTEGER_MAX,
  INTEGER_MIN,
  ISO_TIMESTAMP,
  VARCHAR_DEFAULT_LIMIT,
  checkFieldValues,
} from '../../field-values'
import { buildPublicDocument } from '../public-document'
import { ownKeysOnly } from './own-keys'
import { makeOpenApiFixture, makeTombstoneFixture } from './openapi.fixture'

const fx = makeCardinalityFixture('oafs')
const r = fx.registry
const post = r.content_types[fx.names.post]!

const SHAPES: ResponseShape[] = ['public-list', 'public-item', 'admin-row', 'admin-item']
// Timestamps as the API serves them: Postgres's text form, no time zone.
const NOW = '2026-01-02 03:04:05.123456'

const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(ownKeysOnly(value)).success

// A registry holding one content type with the given fields, parsed through
// core's real parser.
function onlyTypeRegistry(
  name: string,
  fields: Record<string, unknown>[],
  only_one = false,
): { registry: SchemaRegistry; type: ParsedContentType } {
  const parsed = parseOrThrow(
    {
      name, label: 'Variant', type: 'content-type', default_base_path: `${name.slice(9)}-base`, only_one,
      fields: [{ tab: { name: 'main', label: 'Main', fields } }],
    },
    'content-type',
  )
  const registry = buildSchemaRegistry([parsed], { base_paths: [] }, { roles: [], valid_permissions: [] })
  return { registry, type: registry.content_types[name]! }
}

const sys = () => ({ id: randomUUID(), published: true, created_at: NOW, updated_at: NOW })
const contentSys = () => ({ ...sys(), slug: 'a-post', base_path_id: randomUUID() })
const postRow = (extra: Record<string, unknown> = {}) => ({ ...contentSys(), owner: randomUUID(), ...extra })
const paragraphRow = (extra: Record<string, unknown> = {}) => ({
  id: randomUUID(), parent_id: randomUUID(), parent_type: fx.names.post, parent_field: 'f', order: 0,
  created_at: NOW, updated_at: NOW, ...extra,
})
const tagObject = (extra: Record<string, unknown> = {}) => ({ ...sys(), name: 'news', ...extra })

describe('admin-item relation cardinality (ported from the routes codegen)', () => {
  const shape = typeResponseSchema(post, r, 'admin-item').shape

  it('types a many-to-many reference as an array of ids', () => {
    // MUTATION: keep the old `rel === 'one-to-many'` list rule, which types
    // many-to-many as a single id.
    expect(accepts(shape['tags']!, [randomUUID()])).toBe(true)
    expect(accepts(shape['tags']!, randomUUID())).toBe(false)
  })

  it('types a deprecated one-to-many reference as a single id', () => {
    // MUTATION: the same old rule, which types one-to-many as an array.
    expect(accepts(shape['category']!, randomUUID())).toBe(true)
    expect(accepts(shape['category']!, [randomUUID()])).toBe(false)
  })

  it('types a one-to-one paragraph as an object, a one-to-many as an array', () => {
    // MUTATION: wrap every paragraph in z.array.
    expect(accepts(shape['link']!, paragraphRow({ url: 'https://x.test' }))).toBe(true)
    expect(accepts(shape['link']!, [paragraphRow()])).toBe(false)
    const card = paragraphRow({ heading: 'h', card_tag: randomUUID(), card_link: paragraphRow(), card_image: randomUUID() })
    expect(accepts(shape['cards']!, [card])).toBe(true)
    expect(accepts(shape['cards']!, card)).toBe(false)
  })
})

// #56: the documents agree with what the API stores and returns.
describe('nullability follows the relation contract', () => {
  const item = typeResponseSchema(post, r, 'admin-item')

  it('lets an optional "one" relation be null or absent', () => {
    // MUTATION: drop the `.nullable()` for an optional "one" relation. The
    // document then rejects the null the API returns for an empty link.
    expect(accepts(item, postRow({ link: null, category: null }))).toBe(true)
    expect(accepts(item, postRow())).toBe(true)
  })

  it('never makes a list relation or a required field nullable', () => {
    // MUTATION: add `.nullable()` whenever the field is nullable, lists
    // included. The API answers [] for an empty list and refuses null.
    expect(accepts(item, postRow({ tags: [], cards: [] }))).toBe(true)
    expect(accepts(item, postRow({ tags: null }))).toBe(false)
    expect(accepts(item, postRow({ cards: null }))).toBe(false)
    expect(accepts(item, postRow({ owner: null }))).toBe(false)
    const { owner: _owner, ...noOwner } = postRow()
    expect(accepts(item, noOwner)).toBe(false)
  })

  it('follows the column for scalar fields: an optional boolean is never null', () => {
    // MUTATION: decide nullability from `f.nullable` (that is, !required). An
    // optional boolean is NOT NULL with a default, so the document would invite
    // a null that Postgres refuses.
    const flags = parseOrThrow(
      {
        name: 'taxonomy--oafs_flag',
        label: 'Flag',
        type: 'taxonomy-type',
        fields: [
          { name: 'featured', label: 'Featured', type: 'boolean', required: false },
          { name: 'note', label: 'Note', type: 'text/plain', required: false },
        ],
      },
      'taxonomy-type',
    ) as ParsedTaxonomyType
    const schema = typeResponseSchema(flags, r, 'admin-item')
    expect(accepts(schema, { ...sys(), featured: null })).toBe(false)
    expect(accepts(schema, { ...sys() })).toBe(true)
    expect(accepts(schema, { ...sys(), note: null })).toBe(true)
  })
})

describe('relation fields by response shape', () => {
  it('leaves paragraph and many-to-many fields out of the admin list', () => {
    // MUTATION: build admin-row like admin-item.
    const keys = Object.keys(typeResponseSchema(post, r, 'admin-row').shape)
    expect(keys).not.toContain('cards')
    expect(keys).not.toContain('link')
    expect(keys).not.toContain('tags')
    expect(keys).toContain('owner')
    expect(keys).toContain('category')
  })

  it('documents a public relation as its ids or as the included objects', () => {
    // MUTATION: type public relations as ids only. The included tag objects
    // then fail.
    const item = typeResponseSchema(post, r, 'public-item')
    expect(accepts(item, postRow({ tags: [randomUUID()] }))).toBe(true)
    expect(accepts(item, postRow({ tags: [tagObject()] }))).toBe(true)
    expect(accepts(item, postRow({ link: paragraphRow({ url: 'u' }), owner: tagObject() }))).toBe(true)
  })

  it('expands a self-referencing type one level, into stored rows', () => {
    // MUTATION: expand an included object's relations again. Building the
    // tag's schema then never ends, or a nested tag object is accepted.
    const tag = r.taxonomy_types[fx.names.tag]!
    const item = typeResponseSchema(tag, r, 'public-item')
    expect(accepts(item, tagObject({ related_tags: [tagObject()] }))).toBe(true)
    expect(accepts(item, tagObject({ related_tags: [tagObject({ related_tags: [tagObject()] })] }))).toBe(false)
    expect(accepts(item, tagObject({ related_tags: [tagObject({ tag_link: paragraphRow() })] }))).toBe(false)
  })

  it('resolves media on public shapes and keeps the id on admin shapes', () => {
    // MUTATION: type a public media field as its id.
    const { registry, type } = onlyTypeRegistry('content--oafs_photo', [
      { name: 'image', label: 'Image', type: 'image', required: false },
    ])
    const media = {
      id: randomUUID(), type: 'image', url: '/uploads/a.png', mime_type: 'image/png', alt: null,
      file_size: 10, width: 1, height: 1, duration: null, created_at: NOW, updated_at: NOW,
    }
    const row = contentSys()
    expect(accepts(typeResponseSchema(type, registry, 'public-item'), { ...row, image: media })).toBe(true)
    expect(accepts(typeResponseSchema(type, registry, 'public-item'), { ...row, image: null })).toBe(true)
    expect(accepts(typeResponseSchema(type, registry, 'public-item'), { ...row, image: media.id })).toBe(false)
    expect(accepts(typeResponseSchema(type, registry, 'admin-item'), { ...row, image: media.id })).toBe(true)
    expect(accepts(typeResponseSchema(type, registry, 'admin-row'), { ...row, image: media })).toBe(false)
    // MUTATION: keep reference_count on public media (ADR api/0017).
    expect(accepts(typeResponseSchema(type, registry, 'public-item'), { ...row, image: { ...media, reference_count: 1 } })).toBe(false)
    expect(accepts(publicMediaSchema(), media)).toBe(true)
    expect(accepts(mediaItemSchema(), { ...media, reference_count: 1 })).toBe(true)
  })

  it('rejects an undocumented key on a response row', () => {
    // MUTATION: build response objects without `.strict()`.
    expect(accepts(typeResponseSchema(post, r, 'admin-item'), postRow({ stray: 1 }))).toBe(false)
  })
})

describe('tombstoned fields', () => {
  it('appear in no response shape and no request body', () => {
    // MUTATION: drop the `removed` filter.
    const { registry, type, removed } = makeTombstoneFixture('oafs')
    expect(type.fields.filter((f) => f.removed === true).map((f) => f.name)).toEqual(removed)
    for (const shape of SHAPES) {
      const keys = Object.keys(typeResponseSchema(type, registry, shape).shape)
      expect(keys, shape).toContain('title')
      for (const name of removed) expect(keys, shape).not.toContain(name)
    }
    for (const op of ['create', 'update'] as const) {
      const keys = Object.keys(writeBodySchema(type, registry, op).shape)
      for (const name of removed) expect(keys, op).not.toContain(name)
    }
  })
})

describe('request bodies', () => {
  it('require a slug for collection content and carry none for a singleton', () => {
    // MUTATION: always add `slug`.
    const create = writeBodySchema(post, r, 'create')
    expect(accepts(create, { owner: randomUUID() })).toBe(false)
    expect(accepts(create, { owner: randomUUID(), slug: 'a', published: true })).toBe(true)
    const { registry, type } = onlyTypeRegistry(
      'content--oafs_about',
      [{ name: 'body', label: 'Body', type: 'text/plain', required: false }],
      true,
    )
    expect(Object.keys(writeBodySchema(type, registry, 'create').shape)).not.toContain('slug')
    expect(Object.keys(writeBodySchema(type, registry, 'update').shape)).not.toContain('slug')
  })

  it('makes every update field optional and takes no system fields', () => {
    // MUTATION: build the update body like the create body.
    const update = writeBodySchema(post, r, 'update')
    expect(accepts(update, {})).toBe(true)
    const keys = Object.keys(update.shape)
    for (const system of ['id', 'created_at', 'updated_at']) expect(keys).not.toContain(system)
  })
})

describe('programmatic fields (Review Focus 4)', () => {
  const { registry, type } = onlyTypeRegistry('content--oafs_read', [
    { name: 'title', label: 'Title', type: 'text/plain', required: false },
    { name: 'reading_time', label: 'Reading time', type: 'programmatic' },
  ])
  const row = contentSys()

  it('are optional on public shapes, so a list without them validates too', () => {
    // MUTATION: make programmatic fields required in public shapes.
    for (const shape of ['public-list', 'public-item'] as const) {
      expect(accepts(typeResponseSchema(type, registry, shape), row), shape).toBe(true)
      expect(accepts(typeResponseSchema(type, registry, shape), { ...row, reading_time: 4 }), shape).toBe(true)
    }
  })

  it('are absent from admin shapes and request bodies', () => {
    // MUTATION: keep programmatic fields on admin shapes.
    expect(accepts(typeResponseSchema(type, registry, 'admin-item'), { ...row, reading_time: 4 })).toBe(false)
    expect(Object.keys(typeResponseSchema(type, registry, 'admin-row').shape)).not.toContain('reading_time')
    expect(Object.keys(writeBodySchema(type, registry, 'create').shape)).not.toContain('reading_time')
  })
})

describe('programmatic returns in the public document', () => {
  const { registry, type } = onlyTypeRegistry('content--oafs_ret', [
    { name: 'typed', label: 'Typed', type: 'programmatic' },
    { name: 'untyped', label: 'Untyped', type: 'programmatic' },
  ])
  const returns = coreZ.object({ id: coreZ.string(), author: coreZ.object({ name: coreZ.string() }) })
  const programmaticReturns = new Map([[`${type.name}::typed`, returns]])
  const doc = buildPublicDocument({
    registry, prefix: '/api', name: 'Test CMS', rateLimited: false, programmaticReturns,
  })
  const props = (doc.components?.schemas?.[`${type.name}.public-item`] as { properties: Record<string, { type?: string; properties?: Record<string, { properties: Record<string, { type?: string }> }> }> }).properties

  it('renders the declared returns schema for the field', () => {
    // MUTATION: keep z.unknown() for every programmatic field.
    expect(props['typed']!.properties!['author']!.properties['name']!.type).toBe('string')
  })

  it('leaves a programmatic field without returns untyped', () => {
    // MUTATION: apply one field's returns to every programmatic field.
    expect(props['untyped']!.type).toBeUndefined()
    expect(props['untyped']!.properties).toBeUndefined()
  })

  it('accepts null for a typed field, as a failed resolver serves it', () => {
    const schema = typeResponseSchema(type, registry, 'public-item', programmaticReturns)
    expect(accepts(schema, { ...contentSys(), typed: null })).toBe(true)
    expect(accepts(schema, { ...contentSys(), typed: { id: 'a', author: { name: 'n' } } })).toBe(true)
    expect(accepts(schema, { ...contentSys(), typed: { id: 'a' } })).toBe(false)
  })
})

// Cells corrected in Task 5 against the running API
// (response-shapes.integration.test.ts), pinned here without a DB.
describe('what the API really serves', () => {
  const ofx = makeOpenApiFixture('oafx')
  const or = ofx.registry
  const oPost = or.content_types[ofx.names.post]!
  const oTag = or.taxonomy_types[ofx.names.tag]!
  const oAbout = or.content_types[ofx.names.about]!
  const card = (extra: Record<string, unknown> = {}) =>
    paragraphRow({ heading: 'h', card_image: randomUUID(), card_tag: randomUUID(), ...extra })
  const oPostRow = (extra: Record<string, unknown> = {}) => ({
    ...contentSys(), title: 't', owner: randomUUID(), ...extra,
  })
  // A public row carries its required one-to-many paragraph as ids or rows.
  const publicPostRow = (extra: Record<string, unknown> = {}) => oPostRow({ cards: [], ...extra })
  const storedTag = (extra: Record<string, unknown> = {}) => ({ ...sys(), name: 'n', tag_image: randomUUID(), ...extra })

  it('types timestamps as Postgres timestamp text, on every row and in media', () => {
    // MUTATION: keep z.iso.datetime() for timestamp columns. Both drivers
    // return timestamps unparsed, so the API serves `2026-01-02 03:04:05.1`.
    const item = typeResponseSchema(oPost, or, 'admin-row')
    expect(accepts(item, oPostRow({ published_on: '2026-01-02 03:04:05' }))).toBe(true)
    expect(accepts(item, oPostRow({ published_on: '2026-01-02T03:04:05.000Z' }))).toBe(false)
    expect(accepts(item, { ...oPostRow(), created_at: '2026-01-02T03:04:05.000Z' })).toBe(false)
    const media = {
      id: randomUUID(), type: 'image', url: '/u.png', mime_type: 'image/png', alt: null,
      file_size: 1, width: null, height: null, duration: null, reference_count: 0, created_at: NOW, updated_at: NOW,
    }
    expect(accepts(mediaItemSchema(), media)).toBe(true)
    expect(accepts(mediaItemSchema(), { ...media, created_at: '2026-01-02T03:04:05.000Z' })).toBe(false)
  })

  it('serves a float as decimal text, and takes a number in a body', () => {
    // MUTATION: type a float response as z.number(). numeric comes back from
    // the driver as a string.
    for (const shape of SHAPES) {
      const schema = typeResponseSchema(oPost, or, shape)
      expect(accepts(schema.shape['score']!, '4.5'), shape).toBe(true)
      expect(accepts(schema.shape['score']!, 4.5), shape).toBe(false)
    }
    const create = writeBodySchema(oPost, or, 'create')
    const body = { slug: 's', title: 't', owner: randomUUID(), cards: [], published_on: '2026-01-02T03:04:05.000Z' }
    expect(accepts(create, { ...body, score: 4.5 })).toBe(true)
    expect(accepts(create, { ...body, score: '4.5' })).toBe(false)
  })

  it('carries every system column the table has: base_path_id, and slug on singletons', () => {
    // MUTATION: build system entries from a fixed list (id, slug on
    // collections, published, timestamps), as Task 4 did.
    for (const shape of SHAPES) {
      expect(Object.keys(typeResponseSchema(oPost, or, shape).shape), shape).toContain('base_path_id')
      expect(Object.keys(typeResponseSchema(oAbout, or, shape).shape), shape).toEqual(expect.arrayContaining(['slug', 'base_path_id']))
      expect(Object.keys(typeResponseSchema(oTag, or, shape).shape), shape).not.toContain('base_path_id')
    }
    // A singleton still takes no slug: the API sets it.
    // MUTATION: make hasSlug always false. The collection's body then loses
    // its required slug.
    expect(hasSlug(oPost)).toBe(true)
    expect(hasSlug(oAbout)).toBe(false)
    expect(Object.keys(writeBodySchema(oAbout, or, 'create').shape)).not.toContain('slug')
  })

  it('documents an included row as stored: no paragraph or many-to-many keys, even required ones', () => {
    // MUTATION: give included rows their paragraph and many-to-many fields as
    // ids, as Task 4 did. The tag's required tag_link and related_tags are then
    // required on every included tag, which never carries them.
    const item = typeResponseSchema(oPost, or, 'public-item')
    expect(accepts(item, publicPostRow({ owner: storedTag() }))).toBe(true)
    expect(accepts(item, publicPostRow({ owner: storedTag({ tag_link: randomUUID(), related_tags: [] }) }))).toBe(false)
    // Media inside an included row is its id, not the media object.
    expect(accepts(item, publicPostRow({ owner: storedTag({ tag_image: { id: randomUUID() } }) }))).toBe(false)
    // An included card carries no nested paragraph key.
    expect(accepts(item, publicPostRow({ cards: [card()] }))).toBe(true)
    expect(accepts(item, publicPostRow({ cards: [card({ card_link: randomUUID() })] }))).toBe(false)
  })

  it('leaves programmatic fields off included rows', () => {
    // MUTATION: keep programmatic fields on the included surface. The resolver
    // runs for the requested type only.
    const { registry, type } = onlyTypeRegistry('content--oafx_read', [
      { name: 'reading_time', label: 'Reading time', type: 'programmatic' },
      { name: 'self', label: 'Self', type: 'reference', target: 'content--oafx_read', rel: 'one-to-one', required: false },
    ])
    const item = typeResponseSchema(type, registry, 'public-item')
    expect(accepts(item, { ...contentSys(), self: { ...contentSys() } })).toBe(true)
    expect(accepts(item, { ...contentSys(), self: { ...contentSys(), reading_time: 4 } })).toBe(false)
  })

  it('lets an included one-to-one reference be null even when required', () => {
    // MUTATION: drop `.nullable()` from the included form of a 'one'
    // reference. Public reads skip an unpublished target and serve null.
    expect(accepts(typeResponseSchema(oPost, or, 'public-item'), publicPostRow({ owner: null }))).toBe(true)
    const adminItem = typeResponseSchema(oPost, or, 'admin-item')
    expect(accepts(adminItem, publicPostRow())).toBe(true)
    expect(accepts(adminItem, publicPostRow({ owner: null }))).toBe(false)
  })

  it('documents a write response as the stored row: admin-row, without the required paragraph', () => {
    // MUTATION: make admin-row include paragraph fields as required. A POST
    // or PATCH returns RETURNING *, which has no cards key.
    const row = typeResponseSchema(oPost, or, 'admin-row')
    expect(accepts(row, oPostRow())).toBe(true)
    expect(accepts(typeResponseSchema(oPost, or, 'admin-item'), oPostRow())).toBe(false)
  })

  it('names components `${machineName}.${shape}`', () => {
    // MUTATION: keep the PascalCase names. post_2 and post2 then collide.
    const app = new OpenAPIHono()
    const schemas = [
      typeResponseSchema(oPost, or, 'public-item'),
      typeResponseSchema(oPost, or, 'admin-item'),
      writeBodySchema(oPost, or, 'create'),
    ]
    for (const [i, schema] of schemas.entries()) {
      app.openapi(
        createRoute({
          method: 'get', path: `/r${i}`,
          responses: { 200: { description: 'ok', content: { 'application/json': { schema } } } },
        }),
        (c) => c.json({}, 200)
      )
    }
    const names = Object.keys(app.getOpenAPIDocument({ openapi: '3.0.3', info: { title: 't', version: '1' } }).components?.schemas ?? {})
    expect(names).toEqual(expect.arrayContaining([
      `${ofx.names.post}.public-item`,
      `${ofx.names.post}.admin-item`,
      `${ofx.names.post}.create`,
      `${ofx.names.tag}.included`,
      `${ofx.names.card}.included`,
      `${ofx.names.card}.admin-item`,
      `${ofx.names.card}.input`,
      'PublicMedia',
    ]))
  })
})

// What a body may hold is decided by field-values.ts, which every admin write
// runs. The documents describe the same rule rather than a copy of it.
describe('the API\'s value rules (field-values.ts)', () => {
  // A type's create body schema, by field name. The fields come from the
  // registry, so the static shape names only published and slug.
  const bodyFields = (type: ParsedContentType, registry: SchemaRegistry) =>
    writeBodySchema(type, registry, 'create').shape as Record<string, z.ZodType>

  // A type's create body as the document renders it: its properties.
  function bodyProperties(type: ParsedContentType, registry: SchemaRegistry): Record<string, Record<string, unknown>> {
    const app = new OpenAPIHono()
    app.openAPIRegistry.registerPath({
      method: 'post', path: '/x',
      request: { body: { content: { 'application/json': { schema: writeBodySchema(type, registry, 'create') } } } },
      responses: { 200: { description: 'ok' } },
    })
    const schemas = app.getOpenAPIDocument({ openapi: '3.0.3', info: { title: 't', version: '1' } }).components?.schemas ?? {}
    return (schemas[`${type.name}.create`] as { properties: Record<string, Record<string, unknown>> }).properties
  }

  it('builds both surfaces when a declared pattern does not compile, and leaves it off', () => {
    // MUTATION: compile `validation.pattern` with `new RegExp` and no guard.
    // The parser never checks the pattern, so building the document throws a
    // SyntaxError, and both openapi.json routes answer 500.
    const { registry, type } = onlyTypeRegistry('content--oafv_code', [
      { name: 'code', label: 'Code', type: 'text/plain', required: false, pattern: '(abc' },
      { name: 'sku', label: 'SKU', type: 'text/plain', required: false, pattern: '^[A-Z]+$' },
    ])
    const doc = buildPublicDocument({ registry, prefix: '/api', name: 'T', rateLimited: false })
    const item = doc.components?.schemas?.['content--oafv_code.public-item'] as { properties: Record<string, Record<string, unknown>> }
    expect(item.properties['code']).not.toHaveProperty('pattern')
    expect(item.properties['sku']).toHaveProperty('pattern', '^[A-Z]+$')
    const create = writeBodySchema(type, registry, 'create')
    expect(accepts(create, { slug: 's', code: '(abc' })).toBe(true)
    expect(accepts(create, { slug: 's', sku: 'abc' })).toBe(false)
  })

  it('takes every date form the API accepts in a body, and refuses what it refuses', () => {
    // MUTATION: document a body date as z.iso.datetime(), which takes only a
    // full timestamp ending in Z. The API (ISO_TIMESTAMP and isRealDate) also
    // takes a bare date, no seconds, a space separator and an offset.
    const { registry, type } = onlyTypeRegistry('content--oafv_event', [
      { name: 'starts_on', label: 'Starts on', type: 'date', required: false },
    ])
    const date = bodyFields(type, registry)['starts_on']!
    for (const value of ['2026-10-11', '2026-10-11T09:30', '2026-10-11 09:30:00', '2026-10-11T09:30:00+02:00', '2026-10-11T09:30:00.123Z']) {
      expect(accepts(date, value), value).toBe(true)
      expect(checkFieldValues(type.fields, { starts_on: value }, registry), value).toEqual([])
    }
    for (const value of ['not-a-date', '2026-02-30', '2026-10-11T24:00']) {
      expect(accepts(date, value), value).toBe(false)
      expect(checkFieldValues(type.fields, { starts_on: value }, registry), value).not.toEqual([])
    }
    expect(bodyProperties(type, registry)['starts_on']).toMatchObject({ type: 'string', pattern: ISO_TIMESTAMP.source })
  })

  describe('column bounds on a body', () => {
    const { registry, type } = onlyTypeRegistry('content--oafv_bounds', [
      { name: 'note', label: 'Note', type: 'text/plain', required: false },
      { name: 'code', label: 'Code', type: 'text/plain', required: false, limit: 40 },
      { name: 'count', label: 'Count', type: 'integer', required: false },
      { name: 'rank', label: 'Rank', type: 'integer', required: false, min: 1 },
      { name: 'price', label: 'Price', type: 'float', required: false },
      { name: 'ratio', label: 'Ratio', type: 'float', required: false, min: 0, max: 1 },
    ])
    const body = bodyFields(type, registry)
    const props = bodyProperties(type, registry)
    // The API's verdict on one value, for parity with the document.
    const apiAccepts = (name: string, value: unknown) => checkFieldValues(type.fields, { [name]: value }, registry).length === 0

    it('caps a text field without a limit at the default varchar length', () => {
      // MUTATION: apply only `validation.limit`. A text field without one then
      // documents no maxLength, though the API refuses more than 255 characters.
      expect(props['note']).toMatchObject({ maxLength: VARCHAR_DEFAULT_LIMIT })
      expect(props['code']).toMatchObject({ maxLength: 40 })
      for (const [value, ok] of [['x'.repeat(VARCHAR_DEFAULT_LIMIT), true], ['x'.repeat(VARCHAR_DEFAULT_LIMIT + 1), false]] as const) {
        expect(accepts(body['note']!, value)).toBe(ok)
        expect(apiAccepts('note', value)).toBe(ok)
      }
    })

    it("bounds an integer by its column, and by a declared min within it", () => {
      // MUTATION: apply only `validation.min` and `validation.max`. An integer
      // then documents no bounds, though Postgres's integer column has them.
      expect(props['count']).toMatchObject({ type: 'integer', minimum: INTEGER_MIN, maximum: INTEGER_MAX })
      expect(props['rank']).toMatchObject({ minimum: 1, maximum: INTEGER_MAX })
      for (const [value, ok] of [[INTEGER_MIN, true], [INTEGER_MAX, true], [INTEGER_MIN - 1, false], [INTEGER_MAX + 1, false]] as const) {
        expect(accepts(body['count']!, value), String(value)).toBe(ok)
        expect(apiAccepts('count', value), String(value)).toBe(ok)
      }
    })

    it('keeps a float under the decimal column limit, and a declared range inclusive', () => {
      // MUTATION: stack .gt/.lt(DECIMAL_LIMIT) with a declared .min/.max. The
      // document then marks the declared bounds exclusive (minimum 0,
      // exclusiveMinimum true), refusing the 0 and 1 the API takes.
      expect(props['price']).toMatchObject({
        minimum: -DECIMAL_LIMIT, exclusiveMinimum: true, maximum: DECIMAL_LIMIT, exclusiveMaximum: true,
      })
      expect(props['ratio']).toMatchObject({ minimum: 0, maximum: 1 })
      expect(props['ratio']).not.toHaveProperty('exclusiveMinimum')
      expect(props['ratio']).not.toHaveProperty('exclusiveMaximum')
      for (const [value, ok] of [[DECIMAL_LIMIT - 0.5, true], [-(DECIMAL_LIMIT - 0.5), true], [DECIMAL_LIMIT, false], [-DECIMAL_LIMIT, false]] as const) {
        expect(accepts(body['price']!, value), String(value)).toBe(ok)
        expect(apiAccepts('price', value), String(value)).toBe(ok)
      }
    })
  })
})

describe('envelopes', () => {
  it('lists data with pagination meta', () => {
    // MUTATION: leave `meta` out of the list envelope.
    const meta = { total: 1, page: 1, per_page: 10, total_pages: 1, has_next: false, has_prev: false }
    const list = listEnvelope(mediaItemSchema())
    expect(accepts(list, { ok: true, data: [], meta })).toBe(true)
    expect(accepts(list, { ok: true, data: [] })).toBe(false)
  })

  it('limits an error code to the codes a route documents', () => {
    // MUTATION: type the error code as any string.
    const error = errorEnvelope(['NOT_FOUND'])
    expect(accepts(error, { ok: false, error: { code: 'NOT_FOUND', message: 'm' } })).toBe(true)
    expect(accepts(error, { ok: false, error: { code: 'OTHER', message: 'm' } })).toBe(false)
  })
})
