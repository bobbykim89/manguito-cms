import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { getTestDb, authenticatedRequest, seedRoleUsers, testRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import { signToken } from '../auth/jwt'
import { createTestApp } from './test-app'
import { mediaReferenceCount } from './media-reference-count'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { neonHttpOver, type PgPool } from './neon-http'
import { persistJunctionField, persistParagraphField, deleteParagraphField } from '../relations'
import {
  makeCardinalityFixture,
  createFixtureTables,
  dropFixtureTables,
  insertTag,
  countRows,
} from './relation-cardinality.fixture'

const fx = makeCardinalityFixture('rcwrite')
let db: DrizzlePostgresInstance
let app: ReturnType<typeof createTestApp>
let tagA = ''
let tagB = ''
let tagC = ''

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await createFixtureTables(db, fx)
  app = createTestApp(fx.registry, db)
  tagA = await insertTag(db, fx, 'a')
  tagB = await insertTag(db, fx, 'b')
  tagC = await insertTag(db, fx, 'c')
}, 30_000)

afterAll(async () => {
  await dropFixtureTables(db, fx)
})

const POSTS = () => `/admin/api/content/${fx.names.post}`
let slugN = 0

async function create(extra: Record<string, unknown>) {
  const res = await authenticatedRequest(app, 'admin', 'POST', POSTS(), {
    body: { slug: `p-${++slugN}`, title: 'T', owner: tagA, ...extra },
  })
  return { status: res.status, body: (await res.json()) as { data?: { id: string }; error?: { code: string; details?: Array<{ field: string }> } } }
}

async function patch(id: string, body: Record<string, unknown>) {
  const res = await authenticatedRequest(app, 'admin', 'PATCH', `${POSTS()}/${id}`, { body })
  return { status: res.status, body: (await res.json()) as { error?: { code: string; details?: Array<{ field: string }> } } }
}

const linkRows = (parentId: string, field = 'link') =>
  countRows(db, fx.tables.link, `parent_id = '${parentId}' AND parent_field = '${field}'`)

describe('a column named like an Object.prototype key', () => {
  it('is left out of a create and a patch whose body omits it', async () => {
    // MUTATION: keep key in storageBody. The inherited Object constructor is
    // copied into the insert/patch and the write fails or stores garbage.
    const { status, body } = await create({})
    expect(status).toBe(201)
    const read = () => db.execute(sql.raw(`SELECT "constructor" AS c FROM "${fx.tables.post}" WHERE id = '${body.data!.id}'`))
    expect((await read()).rows[0]).toEqual({ c: null })
    expect((await patch(body.data!.id, { title: 'T2' })).status).toBe(200)
    expect((await read()).rows[0]).toEqual({ c: null })
  })
})

describe('writing a one-to-one paragraph', () => {
  it('stores an object', async () => {
    // MUTATION: keep `Array.isArray(body[f.name]) ? … : []` in writeNewItem.
    // The object is dropped and nothing is stored (today's silent loss).
    const { status, body } = await create({ link: { url: 'u1' } })
    expect(status).toBe(201)
    expect(await linkRows(body.data!.id)).toBe(1)
  })

  it('rejects a list with 422 and stores nothing', async () => {
    // MUTATION: drop the relationShapeError call in writeNewItem.
    const { status, body } = await create({ slug: 'list-refused', link: [{ url: 'u1' }] })
    expect(status).toBe(422)
    expect(body.error!.code).toBe('VALIDATION_ERROR')
    expect(body.error!.details!.map((d) => d.field)).toEqual(['link'])
    // MUTATION: run the relation check after the insert.
    expect(await countRows(db, fx.tables.post, `slug = 'list-refused'`)).toBe(0)
  })

  it('null clears it on update', async () => {
    // MUTATION: map null to "skip" instead of an empty list. The row stays.
    const { body } = await create({ link: { url: 'u1' } })
    expect((await patch(body.data!.id, { link: null })).status).toBe(200)
    expect(await linkRows(body.data!.id)).toBe(0)
  })

  it('an update that leaves the field out keeps it', async () => {
    // MUTATION: remove `if (!(f.name in body)) continue` from writeExistingItem's
    // paragraph loop. A title-only PATCH then erases the link.
    const { body } = await create({ link: { url: 'keep' } })
    expect((await patch(body.data!.id, { title: 'renamed' })).status).toBe(200)
    expect(await linkRows(body.data!.id)).toBe(1)
  })

  it('an update with the wrong shape is refused and erases nothing', async () => {
    // MUTATION: validate after the paragraph loop. The rows are deleted first.
    const { body } = await create({ link: { url: 'keep' } })
    expect((await patch(body.data!.id, { link: [{ url: 'x' }] })).status).toBe(422)
    expect(await linkRows(body.data!.id)).toBe(1)
  })

  it('accepts a round-tripped admin read value', async () => {
    // MUTATION: reject objects carrying unknown keys (id, parent_id, order…).
    // The admin edit form saves back exactly what it read.
    const { body } = await create({ link: { url: 'rt' } })
    const read = await authenticatedRequest(app, 'admin', 'GET', `${POSTS()}/${body.data!.id}`)
    const link = ((await read.json()) as { data: { link: Record<string, unknown> } }).data.link
    expect((await patch(body.data!.id, { link })).status).toBe(200)
    expect(await linkRows(body.data!.id)).toBe(1)
  })

  it('stores a nested one-to-one paragraph inside a list item', async () => {
    // MUTATION: keep `Array.isArray(pItem[n.fieldName]) ? … : []` in
    // persistParagraphField. The nested object is dropped.
    const { body } = await create({ cards: [{ heading: 'h', card_link: { url: 'n' }, card_tag: tagA }] })
    const card = await db.execute(
      sql.raw(`SELECT id FROM "${fx.tables.card}" WHERE parent_id = '${body.data!.id}'`)
    )
    const cardId = (card.rows[0] as { id: string }).id
    expect(await linkRows(cardId, 'card_link')).toBe(1)
  })
})

describe('writing references', () => {
  it('a deprecated one-to-many reference stores one id', async () => {
    // MUTATION: reject strings for 'one' references.
    const { status, body } = await create({ category: tagB })
    expect(status).toBe(201)
    const row = await db.execute(sql.raw(`SELECT category FROM "${fx.tables.post}" WHERE id = '${body.data!.id}'`))
    expect((row.rows[0] as { category: string }).category).toBe(tagB)
  })

  it('a list for a "one" reference is a 422, not a 500', async () => {
    // MUTATION: skip reference fields in checkRelationInput. Postgres then
    // fails on `($1, $2)` and the response is a 500.
    expect((await create({ category: [tagA, tagB] })).status).toBe(422)
  })

  it('rejects null for a "many" field', async () => {
    // MUTATION: treat null as []. The request "succeeds" and clears the field.
    expect((await create({ tags: null })).status).toBe(422)
  })

  it('refuses null for a one-to-many paragraph with 422, keeping the stored cards', async () => {
    // MUTATION: map null to an empty list for a 'many' paragraph.
    const { body } = await create({ cards: [{ heading: 'keep', card_tag: tagA }] })
    const res = await patch(body.data!.id, { cards: null })
    expect(res.status).toBe(422)
    expect(res.body.error!.code).toBe('VALIDATION_ERROR')
    expect(res.body.error!.details!.map((d) => d.field)).toEqual(['cards'])
    expect(await countRows(db, fx.tables.card, `parent_id = '${body.data!.id}' AND parent_field = 'cards'`)).toBe(1)
  })

  it('an update that leaves a many-to-many field out keeps its links', async () => {
    // MUTATION: remove `if (!(f.name in body)) continue` from writeExistingItem's
    // junction loop.
    const { body } = await create({ tags: [tagA, tagB] })
    expect((await patch(body.data!.id, { title: 'renamed' })).status).toBe(200)
    expect(await countRows(db, fx.tables.tags, `left_id = '${body.data!.id}'`)).toBe(2)
  })

  it('a malformed id in a "many" reference is a 422 that keeps the existing links', async () => {
    // MUTATION: accept any string array for a 'many' reference. The PATCH then
    // deletes both links, inserts tagA, fails on 'bogus' (22P02) and 500s,
    // leaving one link.
    const { body } = await create({ tags: [tagA, tagB] })
    const res = await patch(body.data!.id, { tags: [tagA, 'bogus'] })
    expect(res.status).toBe(422)
    expect(res.body.error!.code).toBe('VALIDATION_ERROR')
    expect(await countRows(db, fx.tables.tags, `left_id = '${body.data!.id}'`)).toBe(2)
  })
})

// #57: a many-to-many list keeps the order the editor gave it, on every read,
// and stores each linked item once.
describe('many-to-many links keep their order and store each id once', () => {
  const tagLinks = (postId: string) => countRows(db, fx.tables.tags, `left_id = '${postId}'`)
  // The editor's order is the reverse of id order, so a read that sorts by id
  // (or returns rows in any other order) is caught.
  const editorOrder = () => [tagA, tagB].sort().reverse()

  async function editRead(id: string) {
    const res = await authenticatedRequest(app, 'admin', 'GET', `${POSTS()}/${id}`)
    return ((await res.json()) as { data: Record<string, unknown> }).data
  }
  async function publicRead(slug: string, query = '') {
    const res = await app.request(`/api/${fx.basePath}/${slug}${query}`)
    return ((await res.json()) as { data: Record<string, unknown> }).data
  }

  it('reads links in the order they were saved: admin edit read and both public reads', async () => {
    // MUTATION: insert links without their position. Every link then holds 0,
    // and the list comes back in id order. (A read with no ORDER BY at all is
    // caught by the test for links saved before positions existed.)
    const order = editorOrder()
    const { status, body } = await create({ slug: 'ordered-links', tags: order, published: true })
    expect(status).toBe(201)
    expect((await editRead(body.data!.id))['tags']).toEqual(order)
    expect((await publicRead('ordered-links'))['tags']).toEqual(order)
    const included = (await publicRead('ordered-links', '?include=tags'))['tags'] as Array<{ id: string }>
    expect(included.map((t) => t.id)).toEqual(order)
  })

  it('stores a repeated id once, at its first position', async () => {
    // MUTATION: insert every id as sent. [B, A, B] then stores three links, and
    // a public include returns the B tag twice.
    const [first, second] = editorOrder() as [string, string]
    const { body } = await create({ tags: [first, second, first.toUpperCase()] })
    expect(await tagLinks(body.data!.id)).toBe(2)
    expect((await editRead(body.data!.id))['tags']).toEqual([first, second])
  })

  it('reads links saved before positions existed in id order', async () => {
    // MUTATION: order by "order" alone, or drop junctionOrderBy. Links that all
    // hold position 0 (the migration's default) then come back in storage
    // order, which can change.
    const { body } = await create({ tags: editorOrder() })
    await db.execute(sql.raw(`UPDATE "${fx.tables.tags}" SET "order" = 0 WHERE left_id = '${body.data!.id}'`))
    expect((await editRead(body.data!.id))['tags']).toEqual([tagA, tagB].sort())
  })

  // #90: two saves of one item that overlap. Each must leave exactly one
  // save's list, never links from both.
  async function overlappingSaves(conn: DrizzlePostgresInstance) {
    const post = fx.registry.content_types[fx.names.post]!
    const junction = post.fields.find((f) => f.name === 'tags')!.db_column!.junction!
    const saveA = [tagA, tagB]
    const saveB = [tagC]
    for (let round = 0; round < 10; round++) {
      const { body } = await create({})
      const postId = body.data!.id
      await Promise.all([
        persistJunctionField(conn, postId, fx.tables.post, junction, saveA),
        persistJunctionField(conn, postId, fx.tables.post, junction, saveB),
      ])
      expect([saveA, saveB]).toContainEqual((await editRead(postId))['tags'])
    }
  }

  it('overlapping saves of one item leave one save\'s list, on node-postgres', async () => {
    // MUTATION: run the delete and insert outside a transaction, or drop the
    // advisory lock. Both deletes then run before both inserts, and the item
    // ends with a, b and c, which neither save sent.
    await overlappingSaves(db)
  })

  it('overlapping saves of one item leave one save\'s list, on Neon HTTP', async () => {
    // MUTATION: as above, through db.batch. Drizzle's real neon-http driver
    // runs here over a client whose transaction() is a Postgres transaction,
    // as Neon's HTTP transaction endpoint is.
    await overlappingSaves(neonHttpOver(db))
  })

  it('overlapping saves of one item leave one save\'s list, on Neon HTTP with a REPEATABLE READ default', async () => {
    // MUTATION: drop SET TRANSACTION ISOLATION LEVEL READ COMMITTED from the
    // batch. The waiting save's snapshot is then taken before the lock wait,
    // its delete misses the first save's links, and the item ends with a, b and c.
    await overlappingSaves(neonHttpOver(db, 'repeatable read'))
  })

  it('keeps a link another writer stores mid-save once, without failing the save', async () => {
    // MUTATION: remove ON CONFLICT DO NOTHING. The save's insert waits on the
    // other writer's uncommitted link, then fails with 23505 once it commits.
    // The other writer models one that doesn't take the lock, such as an older
    // instance during a deploy.
    const post = fx.registry.content_types[fx.names.post]!
    const junction = post.fields.find((f) => f.name === 'tags')!.db_column!.junction!
    const { body } = await create({})
    const postId = body.data!.id
    const pool = (db as unknown as { $client: PgPool }).$client
    const other = await pool.connect()
    try {
      await other.query('BEGIN')
      await other.query(
        `INSERT INTO "${junction.table_name}" ("${junction.left_column}", "${junction.right_column}", "order") VALUES ($1, $2, 0)`,
        [postId, tagA]
      )
      const save = persistJunctionField(db, postId, fx.tables.post, junction, [tagA])
      save.catch(() => {})
      await waitForInsertBlockedOn(pool, junction.table_name)
      await other.query('COMMIT')
      await save
    } finally {
      await other.query('ROLLBACK').catch(() => {})
      other.release()
    }
    expect((await editRead(postId))['tags']).toEqual([tagA])
  })

  // #145: a link save that passed the route's existence check before the item
  // was deleted. It must report the item gone, whether it inserts links (which
  // then fail their foreign key) or only clears them.
  async function linkSaveAfterItemDeleted(conn: DrizzlePostgresInstance) {
    const post = fx.registry.content_types[fx.names.post]!
    const junction = post.fields.find((f) => f.name === 'tags')!.db_column!.junction!
    const postId = (await create({})).body.data!.id
    expect(await persistJunctionField(conn, postId, fx.tables.post, junction, [tagA])).toBe(true)
    await db.execute(sql.raw(`DELETE FROM "${fx.tables.post}" WHERE id = '${postId}'`))
    expect(await persistJunctionField(conn, postId, fx.tables.post, junction, [tagB])).toBe(false)
    expect(await persistJunctionField(conn, postId, fx.tables.post, junction, [])).toBe(false)
    expect(await countRows(db, fx.tables.tags, `left_id = '${postId}'`)).toBe(0)
  }

  it('a link save for an item deleted before it ran reports the item gone, on node-postgres (#145)', async () => {
    // MUTATION: let the foreign-key failure propagate, or report the save done
    // without checking the item. The update then answers 500 or 200.
    await linkSaveAfterItemDeleted(db)
  })

  it('a link save for an item deleted before it ran reports the item gone, on Neon HTTP (#145)', async () => {
    // MUTATION: as above, through db.batch.
    await linkSaveAfterItemDeleted(neonHttpOver(db))
  })
})

// #131: overlapping saves of one paragraph field, and a save overlapping the
// field's delete. Each must leave one write's rows. Media counts are derived
// from those rows (media-usage.ts), so the rows are what must be right.
describe('overlapping paragraph writes', () => {
  const media = { old: '', a: '', b: '' }

  beforeAll(async () => {
    for (const k of ['old', 'a', 'b'] as const) {
      const r = await db.execute(
        sql`INSERT INTO media (type, url, mime_type, file_size) VALUES ('image', ${`https://x/rcwrite-${k}.png`}, 'image/png', 1) RETURNING id`
      )
      media[k] = (r.rows[0] as { id: string }).id
    }
  })

  afterAll(async () => {
    // Media foreign keys are RESTRICT (#140): the cards holding it go first.
    await db.execute(sql`DELETE FROM ${sql.raw(`"${fx.tables.card}"`)} WHERE card_image IN (${media.old}, ${media.a}, ${media.b})`)
    await db.execute(sql`DELETE FROM media WHERE id IN (${media.old}, ${media.a}, ${media.b})`)
  })

  const cardType = () => fx.registry.paragraph_types[fx.names.card]!
  const saveCards = (conn: DrizzlePostgresInstance, postId: string, items: unknown[]) =>
    persistParagraphField(conn, postId, fx.tables.post, 'cards', cardType(), items, fx.registry)

  async function storedCards(postId: string) {
    const r = await db.execute(
      sql.raw(`SELECT id, heading, card_image FROM "${fx.tables.card}" WHERE parent_id = '${postId}' AND parent_field = 'cards' ORDER BY "order"`)
    )
    return r.rows as Array<{ id: string; heading: string; card_image: string | null }>
  }
  async function nestedLinks(postId: string) {
    return countRows(db, fx.tables.link, `parent_field = 'card_link' AND parent_id IN (SELECT id FROM "${fx.tables.card}" WHERE parent_id = '${postId}')`)
  }

  async function overlappingSaves(conn: DrizzlePostgresInstance) {
    const saveA = [
      { heading: 'a1', card_tag: tagA, card_image: media.a, card_link: { url: 'a1' } },
      { heading: 'a2', card_tag: tagA, card_link: { url: 'a2' } },
    ]
    const saveB = [{ heading: 'b1', card_tag: tagB, card_image: media.b }]
    for (let round = 0; round < 10; round++) {
      const { body } = await create({})
      const postId = body.data!.id
      await saveCards(db, postId, [{ heading: 'old', card_tag: tagA, card_image: media.old }])
      await Promise.all([saveCards(conn, postId, saveA), saveCards(conn, postId, saveB)])
      const stored = await storedCards(postId)
      expect([['a1', 'a2'], ['b1']]).toContainEqual(stored.map((c) => c.heading))
      const aWon = stored[0]!.heading === 'a1'
      expect(await nestedLinks(postId)).toBe(aWon ? 2 : 0)
      expect(stored.map((c) => c.card_image)).toEqual(aWon ? [media.a, null] : [media.b])
    }
  }

  it('leave one save\'s cards on node-postgres', async () => {
    // MUTATION: run the deletes and inserts outside one locked transaction.
    // The post then keeps cards from both saves.
    await overlappingSaves(db)
  })

  it('leave one save\'s cards on Neon HTTP', async () => {
    // MUTATION: as above, through db.batch.
    await overlappingSaves(neonHttpOver(db))
  })

  it('a save overlapping the field\'s delete leaves one write\'s result', async () => {
    // MUTATION: leave deleteParagraphField unlocked. The save's cards then
    // survive alongside the old card, or are half removed.
    for (let round = 0; round < 10; round++) {
      const { body } = await create({})
      const postId = body.data!.id
      await saveCards(db, postId, [{ heading: 'old', card_tag: tagA, card_image: media.old }])
      await Promise.all([
        deleteParagraphField(db, postId, 'cards', cardType(), fx.registry),
        saveCards(db, postId, [{ heading: 'new', card_tag: tagA, card_image: media.a }]),
      ])
      const stored = await storedCards(postId)
      expect([[], ['new']]).toContainEqual(stored.map((c) => c.heading))
    }
  })

  it('saves more cards than one INSERT\'s 65535 bind parameters allow', async () => {
    // MUTATION: insert each table's rows in one statement. A card binds 8
    // values, so 8200 cards need 65600 parameters and Postgres refuses the INSERT.
    const { body } = await create({})
    const postId = body.data!.id
    const items = Array.from({ length: 8200 }, (_, i) => ({ heading: `c${i}`, card_tag: tagA }))
    await saveCards(db, postId, items)
    const stored = await storedCards(postId)
    expect(stored).toHaveLength(8200)
    expect(stored[8199]!.heading).toBe('c8199')
  }, 30_000)

  it('a save whose insert fails keeps the field\'s old cards', async () => {
    // MUTATION: run the statements outside one transaction. The delete then
    // stands when the insert fails on its foreign key, and the old card is lost.
    const { body } = await create({})
    const postId = body.data!.id
    await saveCards(db, postId, [{ heading: 'old', card_tag: tagA }])
    const missingTag = '00000000-0000-4000-8000-0000000000fe'
    await expect(saveCards(db, postId, [{ heading: 'new', card_tag: missingTag }])).rejects.toThrow()
    expect((await storedCards(postId)).map((c) => c.heading)).toEqual(['old'])
  })

  // #133: a save that passed its existence check before the item was deleted
  // reaches persistParagraphField after the delete and its paragraph cleanup
  // committed, so the lock no longer orders them. Calling the save on an item
  // whose row is gone is that interleaving.
  async function saveAfterItemDeleted(conn: DrizzlePostgresInstance) {
    const { body } = await create({})
    const postId = body.data!.id
    expect(await saveCards(conn, postId, [{ heading: 'early', card_tag: tagA }])).toBe(true)
    await db.execute(sql.raw(`DELETE FROM "${fx.tables.post}" WHERE id = '${postId}'`))
    expect(await saveCards(conn, postId, [{ heading: 'late', card_tag: tagA, card_image: media.a, card_link: { url: 'late' } }])).toBe(false)
    expect(await countRows(db, fx.tables.card, `parent_id = '${postId}'`)).toBe(0)
    expect(await nestedLinks(postId)).toBe(0)
    expect(await countRows(db, fx.tables.link, `url = 'late' AND parent_field = 'card_link'`)).toBe(0)
  }

  it('a save for an item deleted before it ran stores no paragraph rows, on node-postgres (#133)', async () => {
    // MUTATION: insert the rows without checking, in the same transaction,
    // that the item still exists. The card and its nested link are left
    // pointing at a deleted item, and nothing ever removes them.
    await saveAfterItemDeleted(db)
  })

  it('a save for an item deleted before it ran stores no paragraph rows, on Neon HTTP (#133)', async () => {
    // MUTATION: as above, through db.batch.
    await saveAfterItemDeleted(neonHttpOver(db))
  })

  it('a save that commits while the field is being deleted leaves no nested rows behind', async () => {
    // MUTATION: leave deleteParagraphField unlocked. The save then commits
    // between the delete's two statements, the second deletes the save's new
    // card, and the card's nested link is left with no parent.
    const { body } = await create({})
    const postId = body.data!.id
    await saveCards(db, postId, [{ heading: 'old', card_tag: tagA }])
    let resume: () => void = () => {}
    const resumed = new Promise<void>((resolve) => { resume = resolve })
    let paused: () => void = () => {}
    const reachedPause = new Promise<void>((resolve) => { paused = resolve })
    // Batch statements: 0 SET TRANSACTION, 1 the lock, 2 the nested links' delete, 3 the cards' delete.
    const pausing = neonHttpOver(db, undefined, async (i) => {
      if (i === 2) {
        paused()
        await resumed
      }
    })
    const del = deleteParagraphField(pausing, postId, 'cards', cardType(), fx.registry)
    await reachedPause
    const save = saveCards(db, postId, [{ heading: 'new', card_tag: tagA, card_link: { url: 'orphan-check' } }])
    save.catch(() => {})
    const pool = (db as unknown as { $client: PgPool }).$client
    // The lock key persistParagraphField and deleteParagraphField share.
    await Promise.race([save, waitForAdvisoryLockWait(pool, `paragraph:${postId}:cards`)])
    resume()
    await Promise.all([del, save])
    expect(
      await countRows(db, fx.tables.link, `url = 'orphan-check' AND parent_id NOT IN (SELECT id FROM "${fx.tables.card}")`)
    ).toBe(0)
    expect((await storedCards(postId)).map((c) => c.heading)).toEqual(['new'])
  })
})

// Resolves once a session is waiting for the advisory lock on `key`. A bigint
// advisory lock shows in pg_locks as classid (high 32 bits) and objid (low 32).
async function waitForAdvisoryLockWait(pool: PgPool, key: string): Promise<void> {
  for (let i = 0; i < 250; i++) {
    const res = (await pool.query(
      `SELECT count(*)::int AS n FROM pg_locks
       WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
         AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
      [key]
    )) as { rows: Array<{ n: number }> }
    if (res.rows[0]!.n > 0) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`no session was waiting for the advisory lock on ${key}`)
}

// Resolves once an INSERT into the table is waiting on a lock, so the test
// commits the other writer's row only after the save's insert has met it.
async function waitForInsertBlockedOn(pool: PgPool, table: string): Promise<void> {
  for (let i = 0; i < 250; i++) {
    const res = (await pool.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1`,
      [`%INSERT INTO "${table}"%`]
    )) as { rows: Array<{ n: number }> }
    if (res.rows[0]!.n > 0) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`no INSERT into ${table} was waiting on a lock`)
}

// #57: values are checked against their columns and declared rules before any
// write, so a bad value cannot fail in Postgres part-way through a save.
describe('values checked before writing', () => {
  const cardRows = (postId: string) => countRows(db, fx.tables.card, `parent_id = '${postId}' AND parent_field = 'cards'`)

  it('refuses a bad value inside a paragraph item before deleting the old items', async () => {
    // MUTATION: drop checkFieldValues from relationInputError. Postgres then
    // refuses the long heading (22001) after the post's old cards are deleted:
    // a 500, and the card the editor had is gone.
    const { body } = await create({ cards: [{ heading: 'kept', card_tag: tagA }] })
    const id = body.data!.id
    const res = await authenticatedRequest(app, 'admin', 'PATCH', `${POSTS()}/${id}`, {
      body: { cards: [{ heading: 'x'.repeat(256), card_tag: tagA }] },
    })
    expect(res.status).toBe(422)
    const err = ((await res.json()) as { error: { code: string; details: Array<{ field: string }> } }).error
    expect(err.code).toBe('VALIDATION_ERROR')
    expect(err.details.map((d) => d.field)).toEqual(['cards[0].heading'])
    expect(await cardRows(id)).toBe(1)
  })

  it('refuses a bad top-level value with 422, and enforces declared rules', async () => {
    // MUTATION: as above. A title over its column length is then a 500, and a
    // rating outside its declared 1 to 5 is stored.
    const long = await create({ title: 'x'.repeat(256) })
    expect(long.status).toBe(422)
    expect(long.body.error!.details!.map((d) => d.field)).toEqual(['title'])
    const outOfRange = await create({ rating: 9 })
    expect(outOfRange.status).toBe(422)
    expect(outOfRange.body.error!.details!.map((d) => d.field)).toEqual(['rating'])
  })

  it('accepts an item read back and sent unchanged, as the admin form does', async () => {
    // MUTATION: accept floats only as numbers. Postgres returns the stored
    // score as "9.9900" and the form sends it back, so every later save of the
    // item would be refused.
    const { body } = await create({ score: 9.99, rating: 3, published_on: '2026-10-11T09:30:00.000Z', cards: [{ heading: 'h', card_tag: tagA }] })
    const id = body.data!.id
    const read = await authenticatedRequest(app, 'admin', 'GET', `${POSTS()}/${id}`)
    const data = ((await read.json()) as { data: Record<string, unknown> }).data
    expect(typeof data['score']).toBe('string') // what makes this test matter
    const { id: _id, created_at: _c, updated_at: _u, base_path_id: _b, ...sendBack } = data
    expect((await patch(id, sendBack)).status).toBe(200)
  })

  it('stores a cleared date ("") as null', async () => {
    // MUTATION: read the PATCH body without emptyValuesToNull. The admin
    // form's cleared date ('') is then refused, where it used to be a 500.
    const { body } = await create({ published_on: '2026-10-11T00:00:00.000Z' })
    const id = body.data!.id
    expect((await patch(id, { published_on: '' })).status).toBe(200)
    const read = await authenticatedRequest(app, 'admin', 'GET', `${POSTS()}/${id}`)
    expect(((await read.json()) as { data: Record<string, unknown> }).data['published_on']).toBeNull()
  })
})

describe('taxonomy writes', () => {
  const TAGS = () => `/admin/api/taxonomy/${fx.names.tag}`

  it('stores a one-to-one paragraph object, and a name-only PATCH keeps it', async () => {
    // MUTATION: wire the fixes into the content routes only. The taxonomy POST
    // drops the object, or its PATCH erases it.
    const created = await authenticatedRequest(app, 'admin', 'POST', TAGS(), { body: { name: 't', tag_link: { url: 'tl' } } })
    expect(created.status).toBe(201)
    const id = ((await created.json()) as { data: { id: string } }).data.id
    expect(await linkRows(id, 'tag_link')).toBe(1)
    const patched = await authenticatedRequest(app, 'admin', 'PATCH', `${TAGS()}/${id}`, { body: { name: 't2' } })
    expect(patched.status).toBe(200)
    expect(await linkRows(id, 'tag_link')).toBe(1)
  })

  it('a taxonomy PATCH with the wrong shape is refused and erases nothing', async () => {
    // MUTATION: drop relationInputError from the taxonomy PATCH.
    const created = await authenticatedRequest(app, 'admin', 'POST', TAGS(), { body: { name: 't', tag_link: { url: 'keep' } } })
    const id = ((await created.json()) as { data: { id: string } }).data.id
    const res = await authenticatedRequest(app, 'admin', 'PATCH', `${TAGS()}/${id}`, { body: { tag_link: [{ url: 'x' }] } })
    expect(res.status).toBe(422)
    expect(await linkRows(id, 'tag_link')).toBe(1)
  })

  it('rejects a list for a one-to-one paragraph', async () => {
    // MUTATION: no relationShapeError in the taxonomy POST.
    const res = await authenticatedRequest(app, 'admin', 'POST', TAGS(), { body: { name: 't', tag_link: [{ url: 'x' }] } })
    expect(res.status).toBe(422)
  })

  const relatedLinks = (id: string) => countRows(db, fx.tables.relatedTags, `left_id = '${id}'`)

  async function createTag(body: Record<string, unknown>) {
    const res = await authenticatedRequest(app, 'admin', 'POST', TAGS(), { body: { name: 't', ...body } })
    expect(res.status).toBe(201)
    return ((await res.json()) as { data: { id: string } }).data.id
  }

  // #115. authenticatedRequest JSON-encodes its body, so these send the raw text.
  async function rawRequest(method: string, path: string, raw: string) {
    const admin = testRoleUsers.find((u) => u.role === 'admin')!
    const token = await signToken({ user_id: admin.id, role: 'admin', token_version: admin.token_version }, 3600)
    return app.request(path, { method, headers: { 'content-type': 'application/json', cookie: `auth_token=${token}` }, body: raw })
  }

  // MUTATION: parse the body with c.req.json() unchecked → malformed JSON is a
  // 500, and null or an array is read as an empty body.
  it.each([['malformed JSON', '{'], ['null', 'null'], ['an array', '[]']])(
    'a taxonomy POST or PATCH with %s as the body → 422 VALIDATION_ERROR',
    async (_label, raw) => {
      const id = await createTag({})
      for (const res of [await rawRequest('POST', TAGS(), raw), await rawRequest('PATCH', `${TAGS()}/${id}`, raw)]) {
        expect(res.status).toBe(422)
        expect(await res.json()).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
      }
    },
  )

  it('stores many-to-many links on create', async () => {
    // MUTATION: leave the taxonomy routes without link saving (before #55 they
    // saved paragraphs only). The links are then silently dropped.
    const id = await createTag({ related_tags: [tagA, tagB] })
    expect(await relatedLinks(id)).toBe(2)
  })

  it('a name-only PATCH keeps the links, and an empty list clears them', async () => {
    // MUTATION: replace links for absent fields too. The name-only PATCH then
    // erases both links.
    const id = await createTag({ related_tags: [tagA, tagB] })
    expect((await authenticatedRequest(app, 'admin', 'PATCH', `${TAGS()}/${id}`, { body: { name: 'renamed' } })).status).toBe(200)
    expect(await relatedLinks(id)).toBe(2)
    expect((await authenticatedRequest(app, 'admin', 'PATCH', `${TAGS()}/${id}`, { body: { related_tags: [] } })).status).toBe(200)
    expect(await relatedLinks(id)).toBe(0)
  })

  it('the taxonomy edit read returns link ids and the one-to-one paragraph', async () => {
    // MUTATION: keep the taxonomy edit read as a bare row (before #55). The
    // admin form then starts both fields empty and its next save clears them.
    const id = await createTag({ related_tags: [tagA], tag_link: { url: 'read-me' } })
    const res = await authenticatedRequest(app, 'admin', 'GET', `${TAGS()}/${id}`)
    const data = ((await res.json()) as { data: Record<string, unknown> }).data
    expect(data['related_tags']).toEqual([tagA])
    expect(data['tag_link']).toMatchObject({ url: 'read-me' })
  })
})

describe('publishing with only `published` in the body', () => {
  // A copy of the fixture with its relation fields required. Their values live
  // in link and paragraph tables, not on the item's row, so the publish check
  // must load them when the body leaves them out.
  function requiredApp() {
    const registry = structuredClone(fx.registry)
    const required = new Set(['tags', 'link', 'related_tags', 'tag_link'])
    for (const owner of [registry.content_types[fx.names.post]!, registry.taxonomy_types[fx.names.tag]!]) {
      for (const f of owner.fields) if (required.has(f.name)) f.required = true
    }
    return createTestApp(registry, db)
  }

  it('publishes a content item whose required relations are already stored', async () => {
    // MUTATION: merge the body with the bare row only (the check before this
    // fix). Both fields then read as missing and the publish is refused.
    const reqApp = requiredApp()
    const created = await authenticatedRequest(reqApp, 'admin', 'POST', POSTS(), {
      body: { slug: `p-${++slugN}`, title: 'T', owner: tagA, tags: [tagA], link: { url: 'u' }, published: false },
    })
    expect(created.status).toBe(201)
    const id = ((await created.json()) as { data: { id: string } }).data.id
    const res = await authenticatedRequest(reqApp, 'admin', 'PATCH', `${POSTS()}/${id}`, { body: { published: true } })
    expect(res.status).toBe(200)
  })

  it('publishes a taxonomy term whose required relations are already stored', async () => {
    // MUTATION: as above, on the taxonomy PATCH.
    const reqApp = requiredApp()
    const TAGS = `/admin/api/taxonomy/${fx.names.tag}`
    const created = await authenticatedRequest(reqApp, 'admin', 'POST', TAGS, {
      body: { name: 't', related_tags: [tagA], tag_link: { url: 'u' }, published: false },
    })
    expect(created.status).toBe(201)
    const id = ((await created.json()) as { data: { id: string } }).data.id
    const res = await authenticatedRequest(reqApp, 'admin', 'PATCH', `${TAGS}/${id}`, { body: { published: true } })
    expect(res.status).toBe(200)
  })

  it('still refuses to publish when a required relation is stored empty', async () => {
    // MUTATION: treat a loaded relation as present whatever it holds. An item
    // with no links would then publish despite the required field. The term is
    // created before the field was required, the only way it can be empty.
    const reqApp = requiredApp()
    const TAGS = `/admin/api/taxonomy/${fx.names.tag}`
    const created = await authenticatedRequest(app, 'admin', 'POST', TAGS, {
      body: { name: 't', related_tags: [], tag_link: { url: 'u' }, published: false },
    })
    expect(created.status).toBe(201)
    const id = ((await created.json()) as { data: { id: string } }).data.id
    const res = await authenticatedRequest(reqApp, 'admin', 'PATCH', `${TAGS}/${id}`, { body: { published: true } })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { error: { code: string; details: Array<{ field: string }> } }
    expect(body.error.code).toBe('PUBLISH_VALIDATION_ERROR')
    expect(body.error.details.map((d) => d.field)).toEqual(['related_tags'])
  })
})

// #54: inputs that pass the shape check but would make Postgres refuse a
// statement part-way through the write. They are refused before any write.
describe('references and required fields checked before writing', () => {
  const MISSING_ID = '00000000-0000-4000-8000-0000000000ff'
  const postsWithSlug = (slug: string) => countRows(db, fx.tables.post, `slug = '${slug}'`)

  it('refuses a link to an item that does not exist, keeping the existing links', async () => {
    // MUTATION: skip findMissingReferences. persistJunctionField then deletes
    // both links, inserts tagA, and fails on the foreign key: a 500 and lost links.
    const { body } = await create({ tags: [tagA, tagB] })
    const res = await authenticatedRequest(app, 'admin', 'PATCH', `${POSTS()}/${body.data!.id}`, {
      body: { tags: [tagA, MISSING_ID] },
    })
    expect(res.status).toBe(422)
    const err = ((await res.json()) as { error: { message: string; details: Array<{ field: string }> } }).error
    expect(err.message).toBe('Relation fields refer to items that do not exist')
    expect(err.details.map((d) => d.field)).toEqual(['tags[1]'])
    expect(await countRows(db, fx.tables.tags, `left_id = '${body.data!.id}'`)).toBe(2)
  })

  it('refuses a paragraph item missing a required field, writing nothing', async () => {
    // MUTATION: skip checkRequiredInParagraphItems. The post row is inserted,
    // then the card insert fails on NOT NULL: a 500 and a half-created post.
    const { status, body } = await create({ cards: [{ heading: 'no tag' }] })
    expect(status).toBe(422)
    expect(body.error!.code).toBe('VALIDATION_ERROR')
    expect(body.error!.details!.map((d) => d.field)).toEqual(['cards[0].card_tag'])
    expect(await postsWithSlug(`p-${slugN}`)).toBe(0)
  })

  it('names a missing reference inside a paragraph item by its path', async () => {
    // MUTATION: collect reference ids from top-level fields only. The card's
    // card_tag then reaches the database and fails on the foreign key.
    const { status, body } = await create({ cards: [{ heading: 'h', card_tag: MISSING_ID }] })
    expect(status).toBe(422)
    expect(body.error!.details!.map((d) => d.field)).toEqual(['cards[0].card_tag'])
    expect(await postsWithSlug(`p-${slugN}`)).toBe(0)
  })

  it('refuses a single reference to an item that does not exist with 422, not 500', async () => {
    // MUTATION: check only many-to-many lists. The insert then fails on the
    // owner foreign key and the client gets a generic 500.
    const { status, body } = await create({ owner: MISSING_ID })
    expect(status).toBe(422)
    expect(body.error!.details!.map((d) => d.field)).toEqual(['owner'])
  })

  it('refuses a media id inside a paragraph item that does not exist, keeping the stored cards', async () => {
    // MUTATION: collect only reference fields. A card image id with no media
    // row then reaches the insert after the old cards were deleted: a 500 and
    // lost cards.
    const { body } = await create({ cards: [{ heading: 'keep', card_tag: tagA }] })
    const res = await authenticatedRequest(app, 'admin', 'PATCH', `${POSTS()}/${body.data!.id}`, {
      body: { cards: [{ heading: 'new', card_tag: tagA, card_image: MISSING_ID }] },
    })
    expect(res.status).toBe(422)
    const err = ((await res.json()) as { error: { details: Array<{ field: string }> } }).error
    expect(err.details.map((d) => d.field)).toEqual(['cards[0].card_image'])
    expect(await countRows(db, fx.tables.card, `parent_id = '${body.data!.id}' AND heading = 'keep'`)).toBe(1)
  })

  it('refuses a media id that is not a UUID with 422, not a 500 from the lookup', async () => {
    // MUTATION: query every collected id as-is. Postgres rejects 'abc' as a
    // uuid (22P02) inside the existence query itself.
    const { status, body } = await create({ cards: [{ card_tag: tagA, card_image: 'abc' }] })
    expect(status).toBe(422)
    expect(body.error!.details!.map((d) => d.field)).toEqual(['cards[0].card_image'])
  })
})

// #134: a save whose later field fails after earlier fields committed. Each
// field is its own transaction, so the earlier fields' rows stay. The counts
// must match what is stored: an image a committed card shows is counted, and
// one only a replaced card held is not.
describe('a save that fails after its paragraphs committed', () => {
  // Fresh media for each test: counts are derived from what items hold, so
  // media shared across tests would be counted for earlier tests' posts too.
  const media = { old: '', next: '' }
  const created: string[] = []
  const failFn = 'rcwrite_fail_insert'

  beforeAll(async () => {
    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION ${failFn}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced failure'; END $$ LANGUAGE plpgsql`))
  })

  beforeEach(async () => {
    for (const k of ['old', 'next'] as const) {
      const r = await db.execute(
        sql`INSERT INTO media (type, url, mime_type, file_size) VALUES ('image', ${`https://x/rcwrite-partial-${k}.png`}, 'image/png', 1) RETURNING id`
      )
      media[k] = (r.rows[0] as { id: string }).id
      created.push(media[k])
    }
  })

  afterAll(async () => {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${failFn} ON "${fx.tables.tags}"`))
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${failFn}()`))
    // Media foreign keys are RESTRICT (#140): the cards holding it go first.
    await db.execute(sql`DELETE FROM ${sql.raw(`"${fx.tables.card}"`)} WHERE card_image = ANY(${sql.param(created)}::uuid[])`)
    await db.execute(sql`DELETE FROM media WHERE id = ANY(${sql.param(created)}::uuid[])`)
  })

  const refCount = (id: string) => mediaReferenceCount(app, id)

  // `tags` is saved after `cards`; its link insert fails while this runs.
  async function withTagLinksFailing<T>(run: () => Promise<T>): Promise<T> {
    await db.execute(sql.raw(`CREATE TRIGGER ${failFn} BEFORE INSERT ON "${fx.tables.tags}" FOR EACH ROW EXECUTE FUNCTION ${failFn}()`))
    try {
      return await run()
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${failFn} ON "${fx.tables.tags}"`))
    }
  }

  const cardImages = async (postId: string) =>
    (await db.execute(sql.raw(`SELECT card_image FROM "${fx.tables.card}" WHERE parent_id = '${postId}' AND parent_field = 'cards'`))).rows.map(
      (r) => (r as { card_image: string | null }).card_image
    )

  it('a create that fails partway stores nothing, so the retry succeeds (#138)', async () => {
    // MUTATION: leave the item row and its saved cards in place when a later
    // field fails. The retry then fails on the slug the first attempt holds.
    const slug = `partial-create-${++slugN}`
    const heading = `card-of-${slug}`
    const body = { slug, title: 'T', owner: tagA, cards: [{ heading, card_tag: tagA, card_image: media.next }], tags: [tagA] }
    const res = await withTagLinksFailing(() => authenticatedRequest(app, 'admin', 'POST', POSTS(), { body }))
    expect(res.status).toBe(500)
    expect(await countRows(db, fx.tables.post, `slug = '${slug}'`)).toBe(0)
    expect(await countRows(db, fx.tables.card, `heading = '${heading}'`)).toBe(0)
    expect(await refCount(media.next)).toBe(0)

    const retry = await authenticatedRequest(app, 'admin', 'POST', POSTS(), { body })
    expect(retry.status).toBe(201)
    expect(await countRows(db, fx.tables.post, `slug = '${slug}'`)).toBe(1)
    expect(await refCount(media.next)).toBe(1)
  })

  it('a create is not readable while its relation fields are being saved, on node-postgres (#144)', async () => {
    // MUTATION: commit the row before its paragraphs and links. A published
    // create is then served while it waits on its tags, and removed after.
    await createHeldOnLinks(app)
  })

  it('a create is not readable while its relation fields are being saved, on Neon HTTP (#144)', async () => {
    // MUTATION: as above, through db.batch.
    await createHeldOnLinks(createTestApp(fx.registry, neonHttpOver(db)))
  })

  // A published create, paused on its tags insert and then failed there.
  async function createHeldOnLinks(server: ReturnType<typeof createTestApp>) {
    const slug = `held-create-${++slugN}`
    await holdingInserts(fx.tables.tags, 'fail', async (gate) => {
      const post = authenticatedRequest(server, 'admin', 'POST', POSTS(), {
        body: { slug, title: 'T', owner: tagA, published: true, cards: [{ heading: slug, card_tag: tagA }], tags: [tagA] },
      })
      await gate.waiting()
      expect((await server.request(`/api/${fx.basePath}/${slug}`)).status).toBe(404)
      expect(await countRows(db, fx.tables.post, `slug = '${slug}'`)).toBe(0)
      gate.release()
      expect((await post).status).toBe(500)
    })
    expect(await countRows(db, fx.tables.post, `slug = '${slug}'`)).toBe(0)
    expect(await countRows(db, fx.tables.card, `heading = '${slug}'`)).toBe(0)
  }

  it('a PATCH whose item is deleted while its paragraphs save answers 404 and stores nothing (#145)', async () => {
    // MUTATION: ignore that the item was gone when its cards were saved. The
    // PATCH then answers 200 for a save that kept nothing.
    const postId = (await create({})).body.data!.id
    await patchWhileItemDeleted(`${POSTS()}/${postId}`, fx.tables.post, postId, fx.tables.card, {
      title: 'edited',
      cards: [{ heading: 'late', card_tag: tagA }],
    })
    expect(await countRows(db, fx.tables.card, `parent_id = '${postId}'`)).toBe(0)
  })

  it('a PATCH whose item is deleted while its links save answers 404 (#145)', async () => {
    // MUTATION: let the link insert's foreign-key failure propagate (500).
    const postId = (await create({})).body.data!.id
    await patchWhileItemDeleted(`${POSTS()}/${postId}`, fx.tables.post, postId, fx.tables.tags, { tags: [tagA] })
  })

  it('a taxonomy PATCH whose term is deleted while its paragraph saves answers 404 (#145)', async () => {
    // MUTATION: drop the taxonomy update's check of persistRelationFields.
    const tagId = await insertTag(db, fx, `held-${++slugN}`)
    await patchWhileItemDeleted(`/admin/api/taxonomy/${fx.names.tag}/${tagId}`, fx.tables.tag, tagId, fx.tables.link, {
      tag_link: { url: 'late' },
    })
    expect(await countRows(db, fx.tables.link, `parent_id = '${tagId}'`)).toBe(0)
  })

  it('a taxonomy PATCH whose term is deleted while its links save answers 404 (#145)', async () => {
    // MUTATION: as above, for its many-to-many field.
    const tagId = await insertTag(db, fx, `held-${++slugN}`)
    await patchWhileItemDeleted(`/admin/api/taxonomy/${fx.names.tag}/${tagId}`, fx.tables.tag, tagId, fx.tables.relatedTags, {
      related_tags: [tagA],
    })
  })

  // Sends a PATCH, holds it on its insert into `heldTable`, deletes the item
  // meanwhile, then lets the PATCH finish: it must answer 404 NOT_FOUND.
  async function patchWhileItemDeleted(path: string, itemTable: string, itemId: string, heldTable: string, body: Record<string, unknown>) {
    await holdingInserts(heldTable, 'pass', async (gate) => {
      const patch = authenticatedRequest(app, 'admin', 'PATCH', path, { body })
      await gate.waiting()
      await db.execute(sql.raw(`DELETE FROM "${itemTable}" WHERE id = '${itemId}'`))
      gate.release()
      const res = await patch
      expect(res.status).toBe(404)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')
    })
  }

  // Pauses every insert into `table` on an advisory lock this test holds. After
  // gate.release() each insert fails or goes ahead. gate.waiting() resolves once
  // a writer is blocked on the lock.
  async function holdingInserts(
    table: string,
    then: 'fail' | 'pass',
    run: (gate: { waiting(): Promise<void>; release(): void }) => Promise<void>
  ) {
    const fn = `rcwrite_hold_${then}`
    const key = `rcwrite-hold-${table}`
    const after = then === 'fail' ? `RAISE EXCEPTION 'forced failure'` : 'RETURN NEW'
    await db.execute(sql.raw(
      `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('${key}', 0)); ${after}; END $$ LANGUAGE plpgsql`
    ))
    await db.execute(sql.raw(`CREATE TRIGGER ${fn} BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${fn}()`))
    let release!: () => void
    const released = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const isLocked = new Promise<void>((r) => (locked = r))
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
      locked()
      await released
    })
    const waiting = async () => {
      for (let i = 0; i < 100; i++) {
        const r = await db.execute(sql`
          SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
            AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(${key}, 0)`)
        if (r.rows.length > 0) return
        await new Promise((r) => setTimeout(r, 50))
      }
      throw new Error(`no writer reached the ${table} insert`)
    }
    try {
      await isLocked
      await run({ waiting, release })
    } finally {
      release()
      await holder.catch(() => {})
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${fn} ON "${table}"`))
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${fn}()`))
    }
  }

  it('an update counts the cards it stored, and releases the ones it replaced', async () => {
    // MUTATION: count a replaced card's image. Its card was deleted when the
    // cards field committed, so nothing holds `old` any more.
    const { body } = await create({ cards: [{ heading: 'old', card_tag: tagA, card_image: media.old }] })
    const postId = body.data!.id
    expect(await refCount(media.old)).toBe(1)
    const res = await withTagLinksFailing(() =>
      authenticatedRequest(app, 'admin', 'PATCH', `${POSTS()}/${postId}`, {
        body: { cards: [{ heading: 'new', card_tag: tagA, card_image: media.next }], tags: [tagA] },
      })
    )
    expect(res.status).toBe(500)
    expect(await cardImages(postId)).toEqual([media.next])
    expect(await refCount(media.next)).toBe(1)
    expect(await refCount(media.old)).toBe(0)
  })

  it('an update that keeps a card\'s image counts it once, and counts the card it added', async () => {
    // MUTATION: count slots or stale rows (the kept image goes to 2), or count
    // nothing the failed save stored (the added card's image stays 0).
    const { body } = await create({ cards: [{ heading: 'old', card_tag: tagA, card_image: media.old }] })
    const postId = body.data!.id
    const res = await withTagLinksFailing(() =>
      authenticatedRequest(app, 'admin', 'PATCH', `${POSTS()}/${postId}`, {
        body: {
          cards: [
            { heading: 'renamed', card_tag: tagA, card_image: media.old },
            { heading: 'added', card_tag: tagA, card_image: media.next },
          ],
          tags: [tagA],
        },
      })
    )
    expect(res.status).toBe(500)
    expect(await refCount(media.old)).toBe(1)
    expect(await refCount(media.next)).toBe(1)
  })
})
