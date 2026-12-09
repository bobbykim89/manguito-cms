import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { getTestDb, authenticatedRequest, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import { createTestApp } from './test-app'
import { linkUniqueName, type DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import {
  makeCardinalityFixture,
  createFixtureTables,
  dropFixtureTables,
  insertTag,
  insertPost,
  insertParagraph,
} from './relation-cardinality.fixture'

const fx = makeCardinalityFixture('rcread')
let db: DrizzlePostgresInstance
let app: ReturnType<typeof createTestApp>
let filledId = ''
let filledLinkId = ''
let emptyId = ''
let tiedId = ''
let twiceId = ''
let tagA = ''
let tagB = ''

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await createFixtureTables(db, fx)
  app = createTestApp(fx.registry, db)
  const tag = await insertTag(db, fx, 'owner-tag')

  filledId = await insertPost(db, fx, { slug: 'filled', owner: tag })
  filledLinkId = await insertParagraph(db, fx.tables.link, {
    parentId: filledId, parentType: fx.tables.post, parentField: 'link', order: 0, values: { url: 'u-top' },
  })
  const cardId = await insertParagraph(db, fx.tables.card, {
    parentId: filledId, parentType: fx.tables.post, parentField: 'cards', order: 0, values: { heading: 'h', card_tag: tag },
  })
  await insertParagraph(db, fx.tables.link, {
    parentId: cardId, parentType: fx.tables.card, parentField: 'card_link', order: 0, values: { url: 'u-nested' },
  })

  emptyId = await insertPost(db, fx, { slug: 'empty', owner: tag })

  // Legacy data: two rows in a one-to-one field, as today's admin allows.
  const legacyId = await insertPost(db, fx, { slug: 'legacy', owner: tag })
  await insertParagraph(db, fx.tables.link, {
    parentId: legacyId, parentType: fx.tables.post, parentField: 'link', order: 1, values: { url: 'second' },
  })
  await insertParagraph(db, fx.tables.link, {
    parentId: legacyId, parentType: fx.tables.post, parentField: 'link', order: 0, values: { url: 'first' },
  })

  // Two cards at one position, the larger id inserted first.
  tiedId = await insertPost(db, fx, { slug: 'tied', owner: tag })
  for (const id of ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001']) {
    await insertParagraph(db, fx.tables.card, {
      parentId: tiedId, parentType: fx.tables.post, parentField: 'cards', order: 0, values: { id, heading: id, card_tag: tag },
    })
  }

  // A link stored twice: (A, 0), (B, 1), (A, 2).
  twiceId = await insertPost(db, fx, { slug: 'twice', owner: tag })
  tagA = await insertTag(db, fx, 'tag-a')
  tagB = await insertTag(db, fx, 'tag-b')
  const post = fx.registry.content_types[fx.names.post]!
  const j = post.fields.find((f) => f.name === 'tags')!.db_column!.junction!
  // The fixture's link tables carry the unique constraint, as codegen makes
  // them. Drop it so this table can hold a duplicate, modelling a database
  // that has not been migrated yet.
  await db.execute(
    sql.raw(`ALTER TABLE "${j.table_name}" DROP CONSTRAINT "${linkUniqueName(j.table_name)}"`)
  )
  for (const [order, tagId] of [[0, tagA], [1, tagB], [2, tagA]] as const) {
    await db.execute(
      j.order_column
        ? sql`INSERT INTO ${sql.raw(`"${j.table_name}"`)} (${sql.raw(`"${j.left_column}"`)}, ${sql.raw(`"${j.right_column}"`)}, "order") VALUES (${twiceId}, ${tagId}, ${order})`
        : sql`INSERT INTO ${sql.raw(`"${j.table_name}"`)} (${sql.raw(`"${j.left_column}"`)}, ${sql.raw(`"${j.right_column}"`)}) VALUES (${twiceId}, ${tagId})`
    )
  }
}, 30_000)

afterAll(async () => {
  await dropFixtureTables(db, fx)
})

async function publicGet(path: string) {
  const res = await app.request(`/api/${fx.basePath}/${path}`)
  return { status: res.status, body: (await res.json()) as { data: Record<string, unknown> } }
}

describe('reading a one-to-one paragraph', () => {
  it('public include returns the single row as an object', async () => {
    // MUTATION: keep `row[fieldName] = byParent[...] ?? []` in
    // resolveRelationField's paragraph branch. `link` is then an array.
    const { status, body } = await publicGet('filled?include=link')
    expect(status).toBe(200)
    expect(Array.isArray(body.data['link'])).toBe(false)
    expect(body.data['link']).toMatchObject({ url: 'u-top' })
  })

  it('public include returns null when the field is empty', async () => {
    // MUTATION: `list[0]` without `?? null`. undefined is dropped from the JSON,
    // so the key goes missing instead of reading null.
    const { body } = await publicGet('empty?include=link')
    expect(body.data['link']).toBeNull()
  })

  it('a read without include returns the single row id, not an array of ids', async () => {
    // MUTATION: keep `.map((r) => r['id'])` unwrapped in resolveRelationBareIds.
    const { body } = await publicGet('filled')
    expect(body.data['link']).toBe(filledLinkId)
  })

  it('returns the lowest-order row when legacy data holds several', async () => {
    // MUTATION: take the last row (`list[list.length - 1]`), or drop
    // `ORDER BY "order"`. The order-1 row inserted first would then win.
    const { body } = await publicGet('legacy?include=link')
    expect(body.data['link']).toMatchObject({ url: 'first' })
  })

  it('leaves one-to-many paragraphs as arrays', async () => {
    // MUTATION: shape every paragraph as 'one'.
    const { body } = await publicGet('filled?include=cards')
    expect(Array.isArray(body.data['cards'])).toBe(true)
    expect((body.data['cards'] as unknown[]).length).toBe(1)
  })

  it('the admin edit read returns objects at both nesting levels', async () => {
    // MUTATION: shape only the top level in the admin read; leave
    // loadParagraphRows' nested assignment as a list. The nested card_link is
    // then an array.
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}/${filledId}`)
    const data = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(data['link']).toMatchObject({ url: 'u-top' })
    const cards = data['cards'] as Array<Record<string, unknown>>
    expect(cards[0]!['card_link']).toMatchObject({ url: 'u-nested' })
  })

  it('the admin edit read returns null for an empty one-to-one paragraph', async () => {
    // MUTATION: leave the admin edit read assignment unshaped. It reads [].
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}/${emptyId}`)
    const data = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(data['link']).toBeNull()
  })
})

describe('stable relation reads', () => {
  it('orders paragraph rows with the same position by id, on every read', async () => {
    // MUTATION: drop the id tiebreaker from ORDER BY "order". Rows with the
    // same position then come back in storage order.
    const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
    const pub = await publicGet('tied?include=cards')
    expect((pub.body.data['cards'] as Array<Record<string, unknown>>).map((c) => c['id'])).toEqual(ids)
    const bare = await publicGet('tied')
    expect(bare.body.data['cards']).toEqual(ids)
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}/${tiedId}`)
    const data = ((await res.json()) as { data: Record<string, unknown> }).data
    expect((data['cards'] as Array<Record<string, unknown>>).map((c) => c['id'])).toEqual(ids)
  })

  it('reads a link stored twice once, keeping first-position order', async () => {
    // MUTATION: skip firstOfEach in any one of the three reads.
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}/${twiceId}`)
    const data = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(data['tags']).toEqual([tagA, tagB])
    const bare = await publicGet('twice')
    expect(bare.body.data['tags']).toEqual([tagA, tagB])
    const inc = await publicGet('twice?include=tags')
    expect((inc.body.data['tags'] as Array<Record<string, unknown>>).map((t) => t['id'])).toEqual([tagA, tagB])
  })
})

describe('chip labels read from the admin list (#57)', () => {
  beforeAll(async () => {
    // A paragraph on tag A, so "no relations" is checked against data that exists.
    await insertParagraph(db, fx.tables.link, {
      parentId: tagA, parentType: fx.tables.tag, parentField: 'tag_link', order: 0, values: { url: 'u-tag' },
    })
  })

  it('returns exactly the items named by repeated filter[id], with no relations', async () => {
    // MUTATION: keep only the last filter[id] in parseFilters (assign instead
    // of collecting an array). The admin's chip labels then get one row and
    // every other chip shows its bare id.
    const res = await authenticatedRequest(
      app, 'admin', 'GET',
      `/admin/api/taxonomy/${fx.names.tag}?filter[id]=${tagA}&filter[id]=${tagB}&per_page=2`
    )
    expect(res.status).toBe(200)
    const rows = ((await res.json()) as { data: Array<Record<string, unknown>> }).data
    expect(rows.map((r) => [r['id'], r['name']]).sort()).toEqual([[tagA, 'tag-a'], [tagB, 'tag-b']].sort())
    // The list leaves relations out: the tag's paragraph field isn't loaded,
    // and the list refuses include (#102).
    expect(rows.every((r) => !('tag_link' in r))).toBe(true)
    // The item read does load it, so the list really is the lighter read.
    const item = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/taxonomy/${fx.names.tag}/${tagA}`)
    const full = ((await item.json()) as { data: Record<string, unknown> }).data
    expect(full['tag_link']).toMatchObject({ url: 'u-tag' })
  })
})

// #102 and #103: an admin list returns each item's stored row. Paragraph and
// many-to-many fields live in other tables and are left out; the item read
// loads them. `include` can't change that, so it is refused with a message
// that says where the relations are.
describe('admin lists return stored rows (#102, #103)', () => {
  type ErrorBody = { ok: false; error: { code: string; message: string } }

  // MUTATION: drop the include refusal → a list with rows answers 200 for
  // some names and "not a valid relation field" for others.
  it('refuses include on a content list that has rows, and says to load the item', async () => {
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}?include=cards`)

    expect(res.status).toBe(400)
    const body = (await res.json()) as ErrorBody
    expect(body.error.code).toBe('INVALID_INCLUDE_FIELD')
    expect(body.error.message).toBe(
      `Admin lists return stored rows and don't expand relations. Get the item from /admin/api/content/${fx.names.post}/{id} for its paragraphs and references.`
    )

    // What the message says to do: the item read has the relations.
    const item = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}/${filledId}`)
    expect(item.status).toBe(200)
    const full = ((await item.json()) as { data: Record<string, unknown> }).data
    expect(full['cards']).toEqual([expect.objectContaining({ heading: 'h' })])
  })

  // MUTATION: refuse include on content lists only → taxonomy lists still say
  // "not a valid relation field" for their own paragraph field.
  it('refuses include on a taxonomy list too, naming its item route', async () => {
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/taxonomy/${fx.names.tag}?include=tag_link`)

    expect(res.status).toBe(400)
    const body = (await res.json()) as ErrorBody
    expect(body.error.message).toContain(`/admin/api/taxonomy/${fx.names.tag}/{id}`)
  })

  // MUTATION: read only the first include value → ?include=&include=cards
  // answers 200 and drops cards without a word.
  it('refuses include given more than once, when any value names a relation', async () => {
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}?include=&include=cards`)

    expect(res.status).toBe(400)
  })

  // MUTATION: refuse any include parameter, even an empty one → a client that
  // always sends include= breaks.
  it('accepts an empty include', async () => {
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}?include=`)

    expect(res.status).toBe(200)
  })

  // #103, recorded as intended: the list row is the stored row.
  // MUTATION: load relations for list rows → paragraph and many-to-many
  // fields appear on the list.
  it('leaves paragraph and many-to-many fields out of content list rows', async () => {
    const res = await authenticatedRequest(app, 'admin', 'GET', `/admin/api/content/${fx.names.post}?filter[id]=${filledId}`)

    expect(res.status).toBe(200)
    const rows = ((await res.json()) as { data: Array<Record<string, unknown>> }).data
    expect(rows).toHaveLength(1)
    expect(rows[0]).not.toHaveProperty('cards')
    expect(rows[0]).not.toHaveProperty('link')
    expect(rows[0]).not.toHaveProperty('tags')
    expect(typeof rows[0]!['owner']).toBe('string')
  })
})

