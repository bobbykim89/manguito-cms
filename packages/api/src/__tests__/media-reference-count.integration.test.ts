import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { getTestDb, authenticatedRequest, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import { createTestApp } from './test-app'
import { makeMediaUsageFixture } from './media-usage.fixture'
import { mediaReferenceCount } from './media-reference-count'
import { tableSql } from './relation-cardinality.fixture'

// #136 and #137: media reference counts come from the media columns when
// media is read, so no write path can leave them wrong. Every write here goes
// through the admin API, the path that used to adjust a stored counter.
const fx = makeMediaUsageFixture('mrc')
const t = fx.tables
const PAGES = `/admin/api/content/${fx.names.page}`
let db: DrizzlePostgresInstance
let app: ReturnType<typeof createTestApp>
let slugN = 0
const seededMedia: string[] = []

async function dropTables(): Promise<void> {
  for (const table of [t.inner, t.card, t.page, t.tag]) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS "${table}" CASCADE`))
  }
  await db.execute(sql`DELETE FROM base_paths WHERE path = ${fx.basePath}`)
}

// The columns follow the media table admin.integration.test.ts creates.
async function ensureMediaTable(): Promise<void> {
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS media (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      type VARCHAR(50) NOT NULL DEFAULT 'image',
      url VARCHAR(2048) NOT NULL,
      mime_type VARCHAR(255) NOT NULL,
      alt VARCHAR(255),
      file_size INTEGER NOT NULL,
      width INTEGER, height INTEGER, duration INTEGER,
      reference_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`))
}

async function insertMedia(storedCount = 0): Promise<string> {
  const r = await db.execute(
    sql`INSERT INTO media (type, url, mime_type, file_size, reference_count)
        VALUES ('image', 'http://localhost/uploads/mrc.png', 'image/png', 1, ${storedCount}) RETURNING id`
  )
  const id = (r.rows[0] as { id: string }).id
  seededMedia.push(id)
  return id
}

async function create(body: Record<string, unknown>): Promise<{ id: string; slug: string }> {
  const slug = `mrc-${++slugN}`
  const res = await authenticatedRequest(app, 'admin', 'POST', PAGES, { body: { slug, published: true, ...body } })
  expect(res.status).toBe(201)
  return { id: ((await res.json()) as { data: { id: string } }).data.id, slug }
}

async function patch(id: string, body: Record<string, unknown>): Promise<void> {
  const res = await authenticatedRequest(app, 'admin', 'PATCH', `${PAGES}/${id}`, { body })
  expect(res.status).toBe(200)
}

const count = (id: string) => mediaReferenceCount(app, id)
const deleteMedia = (id: string) => authenticatedRequest(app, 'admin', 'DELETE', `/admin/api/media/${id}`)

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  await ensureMediaTable()
  await dropTables()
  const r = fx.registry
  for (const [table, type] of [
    [t.page, r.content_types[fx.names.page]!],
    [t.card, r.paragraph_types[fx.names.card]!],
    [t.inner, r.paragraph_types[fx.names.inner]!],
    [t.tag, r.taxonomy_types[fx.names.tag]!],
  ] as const) {
    await db.execute(sql.raw(tableSql(table, type.system_fields, type.fields)))
  }
  await db.execute(sql`INSERT INTO base_paths (name, path) VALUES (${fx.basePath}, ${fx.basePath}) ON CONFLICT (path) DO NOTHING`)
  app = createTestApp(fx.registry, db)
}, 30_000)

afterAll(async () => {
  await dropTables()
  if (seededMedia.length > 0) {
    await db.execute(sql`DELETE FROM media WHERE id = ANY(${sql.param(seededMedia)}::uuid[])`)
  }
})

describe('#136: a save leaves media the item still holds counted', () => {
  it('keeps counting a photo when the cards that also held it are cleared', async () => {
    // MUTATION: work the count out from the request body. Clearing the cards
    // releases X although the photo still shows it.
    const x = await insertMedia()
    const page = await create({ photo: x, cards: [{ card_image: x }] })
    await patch(page.id, { cards: [] })
    expect(await count(x)).toBe(1)
    const res = await deleteMedia(x)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('MEDIA_IN_USE')
  })

  it('keeps counting a card image when the photo is cleared', async () => {
    const x = await insertMedia()
    const page = await create({ photo: x, cards: [{ card_image: x }] })
    await patch(page.id, { photo: null })
    expect(await count(x)).toBe(1)
  })

  it('counts an item once when a card adds the photo it already shows', async () => {
    // MUTATION: count slots. X would read 2 for one item.
    const x = await insertMedia()
    const page = await create({ photo: x })
    await patch(page.id, { cards: [{ card_image: x }] })
    expect(await count(x)).toBe(1)
  })
})

describe('#137: overlapping updates of one item', () => {
  it('overlapping photo changes on one item leave the old photo counted for the other item', async () => {
    // MUTATION: adjust a count from the row read before the update. The sleep
    // holds both PATCHes between their read of A and their update, so both
    // read photo = Y and both release it.
    const y = await insertMedia()
    const x = await insertMedia()
    const z = await insertMedia()
    const a = await create({ photo: y })
    await create({ photo: y })
    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION mrc_slow_update() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$ LANGUAGE plpgsql`))
    await db.execute(sql.raw(`CREATE TRIGGER mrc_slow_update BEFORE UPDATE ON "${t.page}" FOR EACH ROW EXECUTE FUNCTION mrc_slow_update()`))
    try {
      await Promise.all([patch(a.id, { photo: x }), patch(a.id, { photo: z })])
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS mrc_slow_update ON "${t.page}"`))
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS mrc_slow_update()`))
    }
    expect(await count(y)).toBe(1)
  })
})

describe('media routes report the derived count', () => {
  it('reports the derived count whatever the stored column says', async () => {
    // MUTATION: return or check the stored column.
    const x = await insertMedia()
    await create({ photo: x })
    await db.execute(sql`UPDATE media SET reference_count = 7 WHERE id = ${x}`)
    expect(await count(x)).toBe(1)
    const unused = await insertMedia(3)
    expect(await count(unused)).toBe(0)
    expect((await deleteMedia(unused)).status).toBe(200)
  })

  it('lists exactly the unreferenced media as orphaned, with a matching total', async () => {
    // MUTATION: filter the page but not the COUNT(*), or filter on the stored column.
    const held = await insertMedia(0)
    const unheld = await insertMedia(5)
    await create({ cards: [{ card_image: held }] })
    const res = await authenticatedRequest(app, 'admin', 'GET', '/admin/api/media?orphaned=true&per_page=100')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ id: string; reference_count: number }>; meta: { total: number } }
    const ids = body.data.map((m) => m.id)
    expect(ids).toContain(unheld)
    expect(ids).not.toContain(held)
    expect(body.data.every((m) => m.reference_count === 0)).toBe(true)
    if (body.meta.total <= 100) expect(body.meta.total).toBe(body.data.length)
  })

  it('returns the derived count from the alt-text update', async () => {
    // MUTATION: return the UPDATE's RETURNING * unchanged.
    const x = await insertMedia()
    await create({ photo: x })
    await db.execute(sql`UPDATE media SET reference_count = 0 WHERE id = ${x}`)
    const res = await authenticatedRequest(app, 'admin', 'PATCH', `/admin/api/media/${x}`, { body: { alt: 'a' } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { reference_count: number } }).data.reference_count).toBe(1)
  })

  it('fills the count on every row of the media list', async () => {
    // MUTATION: list the stored column.
    const x = await insertMedia()
    await create({ photo: x })
    await db.execute(sql`UPDATE media SET reference_count = 0 WHERE id = ${x}`)
    const res = await authenticatedRequest(app, 'admin', 'GET', '/admin/api/media?per_page=100')
    const rows = ((await res.json()) as { data: Array<{ id: string; reference_count: number }> }).data
    expect(rows.find((m) => m.id === x)?.reference_count).toBe(1)
  })
})

describe('media embedded in public content reads', () => {
  it('embeds media in a public read with its derived count', async () => {
    // MUTATION: embed the media row as stored. X's stored column says 0.
    const x = await insertMedia()
    const p1 = await create({ photo: x })
    await create({ photo: x })
    await db.execute(sql`UPDATE media SET reference_count = 0 WHERE id = ${x}`)
    const res = await app.request(`/api/${fx.basePath}/${p1.slug}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { photo: { id: string; reference_count: number } } }
    expect(body.data.photo.id).toBe(x)
    expect(body.data.photo.reference_count).toBe(2)
  })
})
