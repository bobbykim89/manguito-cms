import { randomUUID } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import type { ParsedContentType, ParsedTaxonomyType, SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { makeCardinalityFixture, parseOrThrow } from '../../__tests__/relation-cardinality.fixture'
import {
  errorEnvelope,
  listEnvelope,
  mediaItemSchema,
  typeResponseSchema,
  writeBodySchema,
  type ResponseShape,
} from '../field-schemas'

const fx = makeCardinalityFixture('oafs')
const r = fx.registry
const post = r.content_types[fx.names.post]!

const SHAPES: ResponseShape[] = ['public-list', 'public-item', 'admin-list', 'admin-item']
const NOW = new Date().toISOString()

// Zod reads an absent optional key through the prototype, so the fixture's
// `constructor` field would see Object.prototype.constructor (a function) on
// every row. A null-prototype copy keeps the check to the row's own keys.
function ownKeysOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ownKeysOnly)
  if (typeof value !== 'object' || value === null) return value
  const copy: Record<string, unknown> = Object.create(null)
  for (const [k, v] of Object.entries(value)) copy[k] = ownKeysOnly(v)
  return copy
}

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
const postRow = (extra: Record<string, unknown> = {}) => ({ ...sys(), slug: 'a-post', owner: randomUUID(), ...extra })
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
    // MUTATION: build admin-list like admin-item.
    const keys = Object.keys(typeResponseSchema(post, r, 'admin-list').shape)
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

  it('expands a self-referencing type one level and keeps ids below it', () => {
    // MUTATION: expand an included object's relations again. Building the
    // tag's schema then never ends, or a nested tag object is accepted.
    const tag = r.taxonomy_types[fx.names.tag]!
    const item = typeResponseSchema(tag, r, 'public-item')
    expect(accepts(item, tagObject({ related_tags: [tagObject({ related_tags: [randomUUID()] })] }))).toBe(true)
    expect(accepts(item, tagObject({ related_tags: [tagObject({ related_tags: [tagObject()] })] }))).toBe(false)
    expect(accepts(item, tagObject({ related_tags: [tagObject({ tag_link: randomUUID() })] }))).toBe(true)
    expect(accepts(item, tagObject({ related_tags: [tagObject({ tag_link: paragraphRow() })] }))).toBe(false)
  })

  it('resolves media on public shapes and keeps the id on admin shapes', () => {
    // MUTATION: type a public media field as its id.
    const { registry, type } = onlyTypeRegistry('content--oafs_photo', [
      { name: 'image', label: 'Image', type: 'image', required: false },
    ])
    const media = {
      id: randomUUID(), type: 'image', url: '/uploads/a.png', mime_type: 'image/png', alt: null,
      file_size: 10, width: 1, height: 1, duration: null, reference_count: 1, created_at: NOW, updated_at: NOW,
    }
    const row = { ...sys(), slug: 'p' }
    expect(accepts(typeResponseSchema(type, registry, 'public-item'), { ...row, image: media })).toBe(true)
    expect(accepts(typeResponseSchema(type, registry, 'public-item'), { ...row, image: null })).toBe(true)
    expect(accepts(typeResponseSchema(type, registry, 'public-item'), { ...row, image: media.id })).toBe(false)
    expect(accepts(typeResponseSchema(type, registry, 'admin-item'), { ...row, image: media.id })).toBe(true)
    expect(accepts(typeResponseSchema(type, registry, 'admin-list'), { ...row, image: media })).toBe(false)
    expect(accepts(mediaItemSchema(), media)).toBe(true)
  })

  it('rejects an undocumented key on a response row', () => {
    // MUTATION: build response objects without `.strict()`.
    expect(accepts(typeResponseSchema(post, r, 'admin-item'), postRow({ stray: 1 }))).toBe(false)
  })
})

describe('tombstoned fields', () => {
  it('appear in no response shape and no request body', () => {
    // MUTATION: drop the `removed` filter.
    const { registry, type } = onlyTypeRegistry('content--oafs_tomb', [
      { name: 'title', label: 'Title', type: 'text/plain', required: false },
      { name: 'rating', label: 'Rating', type: 'integer', required: false, removed: true },
    ])
    expect(type.fields.find((f) => f.name === 'rating')?.removed).toBe(true)
    for (const shape of SHAPES) {
      const keys = Object.keys(typeResponseSchema(type, registry, shape).shape)
      expect(keys, shape).toContain('title')
      expect(keys, shape).not.toContain('rating')
    }
    for (const op of ['create', 'update'] as const) {
      expect(Object.keys(writeBodySchema(type, registry, op).shape), op).not.toContain('rating')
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
  const row = { ...sys(), slug: 'r' }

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
    expect(Object.keys(typeResponseSchema(type, registry, 'admin-list').shape)).not.toContain('reading_time')
    expect(Object.keys(writeBodySchema(type, registry, 'create').shape)).not.toContain('reading_time')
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
