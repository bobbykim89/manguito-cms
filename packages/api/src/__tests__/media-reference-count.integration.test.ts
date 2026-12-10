import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { promises as fs, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { ParsedContentType, SchemaRegistry, StorageAdapter } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { getTestDb, authenticatedRequest, seedRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import { createTestApp } from './test-app'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import { createMediaRepository } from '../repositories/media'
import { makeMediaUsageFixture } from './media-usage.fixture'
import { mediaReferenceCount } from './media-reference-count'
import { tableSql, parseOrThrow } from './relation-cardinality.fixture'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import { neonHttpOver } from './neon-http'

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

describe('#140: the database refuses to delete media an item still holds', () => {
  let dir = ''
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mrc-media-'))
  })
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  const appWith = (registry: SchemaRegistry, storage: StorageAdapter, conn: DrizzlePostgresInstance = db) =>
    createCmsApp({ storage, registry, db: conn }).app

  // The in-use check reads the registry; the page table keeps the photo column
  // and its foreign key. An app whose registry lacks the photo field passes the
  // check for a photo the page holds, as a check that ran just before a save
  // added the photo does.
  function blindToPhoto(): SchemaRegistry {
    const registry = structuredClone(fx.registry)
    const page = registry.content_types[fx.names.page] as ParsedContentType
    page.fields = page.fields.filter((f) => f.name !== 'photo')
    return registry
  }

  // A media row whose file exists in local storage under `dir`.
  async function mediaWithFile(): Promise<{ id: string; file: string }> {
    const key = `image/${crypto.randomUUID()}.png`
    const file = path.join(dir, key)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'png')
    const r = await db.execute(
      sql`INSERT INTO media (type, url, mime_type, file_size) VALUES ('image', ${`http://localhost/uploads/${key}`}, 'image/png', 1) RETURNING id`
    )
    const id = (r.rows[0] as { id: string }).id
    seededMedia.push(id)
    return { id, file }
  }

  const mediaRows = async (id: string) => (await db.execute(sql`SELECT 1 FROM media WHERE id = ${id}`)).rows.length
  const photoOf = async (pageId: string) =>
    ((await db.execute(sql.raw(`SELECT photo FROM "${t.page}" WHERE id = '${pageId}'`))).rows[0] as { photo: string | null }).photo

  it('answers 409 MEDIA_IN_USE for media used after the in-use check, and keeps its file', async () => {
    // MUTATION: keep ON DELETE SET NULL (the delete answers 200 and clears the
    // page's photo), or delete the file before the row (the media survives
    // with its file gone).
    const { id, file } = await mediaWithFile()
    const page = await create({ photo: id })
    const blind = appWith(blindToPhoto(), createLocalAdapter({ upload_dir: dir }))
    const res = await authenticatedRequest(blind, 'admin', 'DELETE', `/admin/api/media/${id}`)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('MEDIA_IN_USE')
    expect(await mediaRows(id)).toBe(1)
    expect(await photoOf(page.id)).toBe(id)
    expect(existsSync(file)).toBe(true)
  })

  // A card row holding `mediaId` that no item reaches: its parent is `parentId`
  // under `parentField`. Returns the card's id.
  async function cardHolding(mediaId: string, parentId: string, parentField: string): Promise<string> {
    const r = await db.execute(sql.raw(
      `INSERT INTO "${t.card}" (parent_id, parent_type, parent_field, card_image) VALUES ('${parentId}', '${t.page}', '${parentField}', '${mediaId}') RETURNING id`
    ))
    return (r.rows[0] as { id: string }).id
  }
  const cardImage = async (cardId: string) =>
    ((await db.execute(sql.raw(`SELECT card_image FROM "${t.card}" WHERE id = '${cardId}'`))).rows[0] as { card_image: string | null }).card_image

  async function deletesMediaOnlyAnOrphanedCardHolds(conn: DrizzlePostgresInstance) {
    const { id, file } = await mediaWithFile()
    const card = await cardHolding(id, crypto.randomUUID(), 'cards')
    expect(await count(id)).toBe(0)
    const res = await authenticatedRequest(appWith(fx.registry, createLocalAdapter({ upload_dir: dir }), conn), 'admin', 'DELETE', `/admin/api/media/${id}`)
    expect(res.status).toBe(200)
    expect(await mediaRows(id)).toBe(0)
    expect(existsSync(file)).toBe(false)
    expect(await cardImage(card)).toBeNull()
  }

  it('deletes media only a card under a deleted item holds, and clears it there, on node-postgres', async () => {
    // MUTATION: delete the media row on its own. The card's RESTRICT foreign
    // key refuses it, and media the Orphaned tab lists answers 409 forever.
    await deletesMediaOnlyAnOrphanedCardHolds(db)
  })

  it('deletes media only a card under a deleted item holds, and clears it there, on Neon HTTP', async () => {
    // MUTATION: as above, through db.batch.
    await deletesMediaOnlyAnOrphanedCardHolds(neonHttpOver(db))
  })

  it('deletes media only a card under a paragraph field its type no longer declares holds', async () => {
    // MUTATION: as above.
    const { id } = await mediaWithFile()
    const page = await create({})
    const card = await cardHolding(id, page.id, 'retired_cards')
    expect(await count(id)).toBe(0)
    const res = await deleteMedia(id)
    expect(res.status).toBe(200)
    expect(await mediaRows(id)).toBe(0)
    expect(await cardImage(card)).toBeNull()
  })

  // The card and inner types stay registered, so their tables and RESTRICT
  // foreign keys stay too, but no field embeds the card type any more, so no
  // owner reaches either type.
  function withoutCardFields(): SchemaRegistry {
    const registry = structuredClone(fx.registry)
    const page = registry.content_types[fx.names.page] as ParsedContentType
    page.fields = page.fields.filter((f) => f.name !== 'cards' && f.name !== 'extras')
    return registry
  }

  async function deletesMediaOnlyRowsOfAnUnembeddedTypeHold(conn: DrizzlePostgresInstance) {
    const { id } = await mediaWithFile()
    const card = await cardHolding(id, crypto.randomUUID(), 'cards')
    const inner = (
      await db.execute(sql.raw(
        `INSERT INTO "${t.inner}" (parent_id, parent_type, parent_field, inner_file) VALUES ('${card}', '${t.card}', 'inner', '${id}') RETURNING id`
      ))
    ).rows[0] as { id: string }
    const res = await authenticatedRequest(appWith(withoutCardFields(), createLocalAdapter({ upload_dir: dir }), conn), 'admin', 'DELETE', `/admin/api/media/${id}`)
    expect(res.status).toBe(200)
    expect(await mediaRows(id)).toBe(0)
    expect(await cardImage(card)).toBeNull()
    const innerFile = (await db.execute(sql.raw(`SELECT inner_file FROM "${t.inner}" WHERE id = '${inner.id}'`))).rows[0] as { inner_file: string | null }
    expect(innerFile.inner_file).toBeNull()
  }

  it('deletes media only rows of a paragraph type no field embeds hold, on node-postgres', async () => {
    // MUTATION: release only the paragraph types an owner path reaches. The
    // card's and the inner row's RESTRICT foreign keys refuse the delete, and
    // it answers 409 for media the Orphaned tab lists.
    await deletesMediaOnlyRowsOfAnUnembeddedTypeHold(db)
  })

  it('deletes media only rows of a paragraph type no field embeds hold, on Neon HTTP', async () => {
    // MUTATION: as above, through db.batch.
    await deletesMediaOnlyRowsOfAnUnembeddedTypeHold(neonHttpOver(db))
  })

  it('keeps media a card an item reaches holds, and leaves the card alone', async () => {
    // MUTATION: clear every row holding the media. The page's card loses its
    // image and the media is deleted although the page shows it.
    const { id } = await mediaWithFile()
    const page = await create({ cards: [{ card_image: id }] })
    await cardHolding(id, crypto.randomUUID(), 'cards')
    const res = await deleteMedia(id)
    expect(res.status).toBe(409)
    expect(await mediaRows(id)).toBe(1)
    const cards = (await db.execute(sql.raw(`SELECT card_image FROM "${t.card}" WHERE parent_id = '${page.id}'`))).rows
    expect(cards).toEqual([{ card_image: id }])
  })

  it('deletes media only an unreachable row holds in a required media column, with that row', async () => {
    // MUTATION: only clear nullable columns. The required column can't be
    // cleared, its RESTRICT key refuses the delete, and the media is stuck.
    const badge = parseOrThrow(
      { name: 'paragraph--mrcreq_badge', label: 'Badge', type: 'paragraph-type', fields: [{ name: 'badge_image', label: 'Badge image', type: 'image', required: true }] },
      'paragraph-type'
    )
    const owner = parseOrThrow(
      {
        name: 'content--mrcreq_owner', label: 'Owner', type: 'content-type', default_base_path: fx.basePath, only_one: false,
        fields: [{ tab: { name: 'main', label: 'Main', fields: [{ name: 'badges', label: 'Badges', type: 'paragraph', ref: 'paragraph--mrcreq_badge', rel: 'one-to-many', required: false }] } }],
      },
      'content-type'
    )
    const registry = buildSchemaRegistry([badge, owner], { base_paths: [] }, fx.registry.roles)
    const ownerType = registry.content_types['content--mrcreq_owner']!
    const badgeType = registry.paragraph_types['paragraph--mrcreq_badge']!
    const [ownerTable, badgeTable] = [ownerType.db.table_name, badgeType.db.table_name]
    await db.execute(sql.raw(`DROP TABLE IF EXISTS "${badgeTable}", "${ownerTable}" CASCADE`))
    await db.execute(sql.raw(tableSql(ownerTable, ownerType.system_fields, ownerType.fields)))
    await db.execute(sql.raw(tableSql(badgeTable, badgeType.system_fields, badgeType.fields)))
    try {
      const { id } = await mediaWithFile()
      await db.execute(sql.raw(
        `INSERT INTO "${badgeTable}" (parent_id, parent_type, parent_field, badge_image) VALUES ('${crypto.randomUUID()}', '${ownerTable}', 'badges', '${id}')`
      ))
      const res = await authenticatedRequest(appWith(registry, createLocalAdapter({ upload_dir: dir })), 'admin', 'DELETE', `/admin/api/media/${id}`)
      expect(res.status).toBe(200)
      expect(await mediaRows(id)).toBe(0)
      expect((await db.execute(sql.raw(`SELECT 1 FROM "${badgeTable}" WHERE badge_image = '${id}'`))).rows).toEqual([])
    } finally {
      await db.execute(sql.raw(`DROP TABLE IF EXISTS "${badgeTable}", "${ownerTable}" CASCADE`))
    }
  })

  async function repositoryRefusesMediaAnItemHolds(conn: DrizzlePostgresInstance) {
    // The route checks first; the repository's delete must refuse on its own
    // too, for a save that adds the media after that check.
    const { id } = await mediaWithFile()
    const page = await create({ cards: [{ card_image: id }] })
    const orphan = await cardHolding(id, crypto.randomUUID(), 'cards')
    await expect(createMediaRepository(conn, fx.registry).delete(id)).rejects.toMatchObject({ code: 'MEDIA_IN_USE' })
    expect(await mediaRows(id)).toBe(1)
    expect((await db.execute(sql.raw(`SELECT card_image FROM "${t.card}" WHERE parent_id = '${page.id}'`))).rows).toEqual([{ card_image: id }])
    // Nothing is released while an item holds the media.
    expect(await cardImage(orphan)).toBe(id)
  }

  it('the repository refuses to delete media an item holds, on node-postgres', async () => {
    // MUTATION: drop "AND NOT held" from the release or the delete. The
    // orphaned card is cleared, or the page's card refuses through its key
    // (23503) rather than MEDIA_IN_USE.
    await repositoryRefusesMediaAnItemHolds(db)
  })

  it('the repository refuses to delete media an item holds, on Neon HTTP', async () => {
    // MUTATION: as above, through db.batch.
    await repositoryRefusesMediaAnItemHolds(neonHttpOver(db))
  })

  it('deletes unused media and its file', async () => {
    // MUTATION: skip the storage delete once the row is gone.
    const { id, file } = await mediaWithFile()
    const res = await authenticatedRequest(appWith(fx.registry, createLocalAdapter({ upload_dir: dir })), 'admin', 'DELETE', `/admin/api/media/${id}`)
    expect(res.status).toBe(200)
    expect(await mediaRows(id)).toBe(0)
    expect(existsSync(file)).toBe(false)
  })

  it('keeps the delete when the stored url gives no storage key', async () => {
    // MUTATION: parse the url outside the logged storage step. new URL throws
    // after the row is gone, so the delete answers 500 and a retry 404.
    const r = await db.execute(
      sql`INSERT INTO media (type, url, mime_type, file_size) VALUES ('image', 'uploads/relative.png', 'image/png', 1) RETURNING id`
    )
    const id = (r.rows[0] as { id: string }).id
    seededMedia.push(id)
    const res = await authenticatedRequest(appWith(fx.registry, createLocalAdapter({ upload_dir: dir })), 'admin', 'DELETE', `/admin/api/media/${id}`)
    expect(res.status).toBe(200)
    expect(await mediaRows(id)).toBe(0)
  })

  it('keeps the delete when storage fails to remove the file afterwards', async () => {
    // MUTATION: answer 502 after the row is gone. The media has left the
    // library, and a retry can only answer 404.
    const { id } = await mediaWithFile()
    const failing: StorageAdapter = {
      ...createLocalAdapter({ upload_dir: dir }),
      async delete() {
        throw new Error('storage down')
      },
    }
    const res = await authenticatedRequest(appWith(fx.registry, failing), 'admin', 'DELETE', `/admin/api/media/${id}`)
    expect(res.status).toBe(200)
    expect(await mediaRows(id)).toBe(0)
  })
})
