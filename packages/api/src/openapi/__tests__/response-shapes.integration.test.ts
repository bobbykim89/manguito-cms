import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { getTestDb, authenticatedRequest, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { z } from '@hono/zod-openapi'
import { createCmsApp } from '../../app'
import { createLocalAdapter } from '../../storage/adapters/local'
import { itemEnvelope, listEnvelope, mediaItemSchema, typeResponseSchema, createdUserSchema, userSchema } from '../field-schemas'
import { adminContentIndexEntry, adminTaxonomyIndexEntry } from '../document-parts'
import {
  createOpenApiTables,
  dropOpenApiTables,
  makeOpenApiFixture,
  seedOpenApiRows,
  type SeededIds,
} from './openapi.fixture'
import { ownKeysOnly } from './own-keys'

// Spec §6 pinned against the running API: every documented shape must
// validate the body the real route returns. Where they disagree, the schema
// is what changes, never the handler.

const fx = makeOpenApiFixture('oars')
const r = fx.registry
const post = r.content_types[fx.names.post]!
const about = r.content_types[fx.names.about]!
const tag = r.taxonomy_types[fx.names.tag]!
const INCLUDE_ALL = 'image,link,cards,owner,tags'

let db: DrizzlePostgresInstance
let app: ReturnType<typeof createCmsApp>['app']
let ids: SeededIds

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await createOpenApiTables(db, fx)
  ids = await seedOpenApiRows(db, fx)
  app = createCmsApp({ registry: r, db, storage: createLocalAdapter(), resolvers: fx.resolvers }).app
}, 30_000)

afterAll(async () => {
  await dropOpenApiTables(db, fx)
})

type Body = { data: Record<string, unknown> | Array<Record<string, unknown>> }

// The status first, then the documented envelope. A failure names the path
// and key the schema and the response disagree on.
async function expectShape(res: Response, status: number, schema: z.ZodType): Promise<Body> {
  const body = (await res.json()) as Body
  expect(res.status, JSON.stringify(body)).toBe(status)
  const issues = schema.safeParse(ownKeysOnly(body)).error?.issues
  expect(issues?.map((i) => `${i.path.join('.')}: ${i.message}`)).toBeUndefined()
  return body
}

const publicList = (type: typeof post | typeof tag) => listEnvelope(typeResponseSchema(type, r, 'public-list'))
const publicItem = (type: typeof post | typeof tag) => itemEnvelope(typeResponseSchema(type, r, 'public-item'))

describe('public responses match the public shapes', () => {
  it('a content list, without and with every relation included', async () => {
    // MUTATION: make the included tag's required many-to-many field required
    // on included rows. The stored row never carries it, so ?include=owner fails.
    await expectShape(await app.request(`/api/${fx.basePath}`), 200, publicList(post))
    const included = await expectShape(await app.request(`/api/${fx.basePath}?include=${INCLUDE_ALL}`), 200, publicList(post))
    const row = (included.data as Array<Record<string, unknown>>)[0]!
    // The include really expanded, so the object branch is what validated.
    expect(row['owner']).toMatchObject({ id: ids.tagA })
    expect(row['cards']).toEqual([expect.objectContaining({ heading: 'Card' })])
  })

  it('a content item, without and with every relation included', async () => {
    // MUTATION: leave base_path_id out of content rows. Every content
    // response then carries an undocumented key.
    await expectShape(await app.request(`/api/${fx.basePath}/${ids.postSlug}`), 200, publicItem(post))
    const included = await expectShape(await app.request(`/api/${fx.basePath}/${ids.postSlug}?include=${INCLUDE_ALL}`), 200, publicItem(post))
    // MUTATION: drop `include` from the item request. The id branch of each
    // union then validates, and these expansions are missing.
    const data = included.data as Record<string, unknown>
    expect(data['owner']).toMatchObject({ id: ids.tagA, name: 'tag-a' })
    expect(data['cards']).toEqual([expect.objectContaining({ heading: 'Card' })])
  })

  it('an included one-to-one reference reads null when its target is unpublished', async () => {
    // MUTATION: document an included required reference as never null.
    await db.execute(sql`UPDATE ${sql.raw(`"${fx.tables.tag}"`)} SET published = false WHERE id = ${ids.tagA}`)
    try {
      const res = await app.request(`/api/${fx.basePath}/${ids.postSlug}?include=owner`)
      const body = await expectShape(res, 200, publicItem(post))
      expect((body.data as Record<string, unknown>)['owner']).toBeNull()
    } finally {
      await db.execute(sql`UPDATE ${sql.raw(`"${fx.tables.tag}"`)} SET published = true WHERE id = ${ids.tagA}`)
    }
  })

  it('serves a programmatic field with on_list: false on items only (Review Focus 4)', async () => {
    // MUTATION: make programmatic fields required in public shapes. The list
    // rows lack item_only and fail.
    const list = await expectShape(await app.request(`/api/${fx.basePath}`), 200, publicList(post))
    const row = (list.data as Array<Record<string, unknown>>)[0]!
    expect(row).toHaveProperty('reading_time', 4)
    expect(row).not.toHaveProperty('item_only')
    const item = await expectShape(await app.request(`/api/${fx.basePath}/${ids.postSlug}`), 200, publicItem(post))
    expect(item.data).toHaveProperty('item_only', 'only on items')
  })

  it('the singleton', async () => {
    // MUTATION: leave slug off singleton responses, as Task 4 did.
    await expectShape(await app.request(`/api/${fx.singletonBasePath}`), 200, itemEnvelope(typeResponseSchema(about, r, 'public-item')))
  })

  it('a taxonomy list and item', async () => {
    // MUTATION: type a public media field as its id.
    // MUTATION: keep the counter on public reads. The strict PublicMedia schema then rejects reference_count.
    await expectShape(await app.request(`/api/taxonomy/${fx.names.tag}`), 200, publicList(tag))
    await expectShape(await app.request(`/api/taxonomy/${fx.names.tag}/${ids.tagA}`), 200, publicItem(tag))
  })
})

describe('admin responses match the admin shapes', () => {
  const base = `/admin/api/content/${fx.names.post}`

  it('the media list and item', async () => {
    // MUTATION: make duration non-nullable in mediaItemSchema. An image has
    // no duration, so the seeded row's is null.
    await expectShape(await authenticatedRequest(app, 'admin', 'GET', '/admin/api/media'), 200, listEnvelope(mediaItemSchema()))
    await expectShape(await authenticatedRequest(app, 'admin', 'GET', `/admin/api/media/${ids.media}`), 200, itemEnvelope(mediaItemSchema()))
  })

  it('the content list', async () => {
    // MUTATION: make admin-row include paragraph fields as required.
    await expectShape(await authenticatedRequest(app, 'admin', 'GET', base), 200, listEnvelope(typeResponseSchema(post, r, 'admin-row')))
  })

  it('the content item', async () => {
    // MUTATION: type admin-item paragraph rows without their system columns.
    await expectShape(await authenticatedRequest(app, 'admin', 'GET', `${base}/${ids.post}`), 200, itemEnvelope(typeResponseSchema(post, r, 'admin-item')))
  })

  it('create and update responses', async () => {
    // MUTATION: document a write response as admin-item. The stored row it
    // returns has no paragraph or many-to-many keys, and cards is required.
    const write = itemEnvelope(typeResponseSchema(post, r, 'admin-row'))
    const created = await expectShape(
      await authenticatedRequest(app, 'admin', 'POST', base, {
        body: {
          slug: 'created', title: 'Created', owner: ids.tagA, published: true,
          cards: [{ heading: 'New card', card_tag: ids.tagB }], tags: [ids.tagB],
        },
      }),
      201,
      write
    )
    const id = (created.data as Record<string, unknown>)['id'] as string
    await expectShape(await authenticatedRequest(app, 'admin', 'PATCH', `${base}/${id}`, { body: { title: 'Changed' } }), 200, write)
  })

  it('taxonomy create and update responses', async () => {
    // MUTATION: document a taxonomy write as admin-item. The stored row has
    // no tag_link or related_tags key, and both are required.
    const write = itemEnvelope(typeResponseSchema(tag, r, 'admin-row'))
    const path = `/admin/api/taxonomy/${fx.names.tag}`
    const created = await expectShape(
      await authenticatedRequest(app, 'admin', 'POST', path, {
        body: { name: 'tag-c', tag_image: ids.media, tag_link: { url: 'https://c.test' }, related_tags: [ids.tagA], published: true },
      }),
      201,
      write
    )
    const id = (created.data as Record<string, unknown>)['id'] as string
    await expectShape(await authenticatedRequest(app, 'admin', 'PATCH', `${path}/${id}`, { body: { name: 'tag-c2' } }), 200, write)
  })

  it('the singleton PUT, saving the row and creating it on the first save', async () => {
    // MUTATION: leave slug off singleton rows, as Task 4 did. Both PUT
    // responses then carry an undocumented key. (The fixture singleton has
    // no relation field, so admin-item and admin-row coincide for it.)
    const write = itemEnvelope(typeResponseSchema(about, r, 'admin-row'))
    const path = `/admin/api/content/${fx.names.about}`
    await expectShape(await authenticatedRequest(app, 'admin', 'PUT', path, { body: { body: 'Saved' } }), 200, write)
    await db.execute(sql`DELETE FROM ${sql.raw(`"${fx.tables.about}"`)}`)
    const first = await expectShape(
      await authenticatedRequest(app, 'admin', 'PUT', path, { body: { body: 'First save', published: true } }),
      201,
      write
    )
    expect(first.data).toMatchObject({ body: 'First save', slug: fx.names.about })
  })

  it('a user create, read and update', async () => {
    // MUTATION: type a user's created_at as an ISO date-time. The raw SELECT
    // returns Postgres timestamp text. (The seeded role users' fixed ids are
    // not RFC 4122 UUIDs, so this checks a user the API creates.)
    const email = 'oars-user@test.local'
    try {
      const created = await expectShape(
        await authenticatedRequest(app, 'admin', 'POST', '/admin/api/users', { body: { email, role: 'viewer' } }),
        201,
        itemEnvelope(createdUserSchema())
      )
      const id = (created.data as Record<string, unknown>)['id'] as string
      // The list: its envelope, then the created row as the documented User.
      // The seeded role users' ids fail z.uuid(), so only this row is checked.
      // MUTATION: leave must_change_password out of userSchema. The strict
      // schema then rejects the listed row's key.
      const list = await expectShape(
        await authenticatedRequest(app, 'admin', 'GET', '/admin/api/users'),
        200,
        itemEnvelope(z.array(z.record(z.string(), z.unknown())))
      )
      const listed = (list.data as Array<Record<string, unknown>>).find((u) => u['id'] === id)
      expect(listed).toBeDefined()
      const issues = userSchema().safeParse(ownKeysOnly(listed)).error?.issues
      expect(issues?.map((i) => `${i.path.join('.')}: ${i.message}`)).toBeUndefined()
      await expectShape(await authenticatedRequest(app, 'admin', 'GET', `/admin/api/users/${id}`), 200, itemEnvelope(userSchema()))
      await expectShape(
        await authenticatedRequest(app, 'admin', 'PATCH', `/admin/api/users/${id}`, { body: { email } }),
        200,
        itemEnvelope(userSchema())
      )
    } finally {
      await db.execute(sql`DELETE FROM users WHERE email = ${email}`)
    }
  })

  it('the content and taxonomy index routes', async () => {
    // MUTATION: leave count out of the admin index entries. The strict
    // entries then reject the key every row carries.
    const content = await expectShape(await authenticatedRequest(app, 'admin', 'GET', '/admin/api/content'), 200, itemEnvelope(z.array(adminContentIndexEntry)))
    expect(content.data).toContainEqual(expect.objectContaining({ name: fx.names.post, only_one: false }))
    const taxonomy = await expectShape(await authenticatedRequest(app, 'admin', 'GET', '/admin/api/taxonomy'), 200, itemEnvelope(z.array(adminTaxonomyIndexEntry)))
    expect(taxonomy.data).toContainEqual(expect.objectContaining({ name: fx.names.tag }))
  })
})
