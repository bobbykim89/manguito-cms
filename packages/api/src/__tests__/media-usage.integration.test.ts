import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { getTestDb, testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import { createMediaReferenceCounter } from '../media-usage'
import { makeMediaUsageFixture } from './media-usage.fixture'
import { insertParagraph, parseOrThrow, tableSql } from './relation-cardinality.fixture'
import { neonHttpOver } from './neon-http'

const fx = makeMediaUsageFixture('muint')
const t = fx.tables
let db: DrizzlePostgresInstance
let basePathId = ''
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

async function insertMedia(): Promise<string> {
  const r = await db.execute(
    sql`INSERT INTO media (type, url, mime_type, file_size) VALUES ('image', 'http://localhost/uploads/muint.png', 'image/png', 1) RETURNING id`
  )
  const id = (r.rows[0] as { id: string }).id
  seededMedia.push(id)
  return id
}

async function insertPage(photo: string | null = null): Promise<string> {
  const r = await db.execute(
    sql`INSERT INTO ${sql.raw(`"${t.page}"`)} (slug, base_path_id, published, photo)
        VALUES (${`muint-${randomUUID()}`}, ${basePathId}, true, ${photo}) RETURNING id`
  )
  return (r.rows[0] as { id: string }).id
}

const insertCard = (parent: string, field: string, image: string | null): Promise<string> =>
  insertParagraph(db, t.card, { parentId: parent, parentType: t.page, parentField: field, order: 0, values: { card_image: image } })

beforeAll(async () => {
  db = await getTestDb()
  await ensureMediaTable()
  await dropTables()
  const r = fx.registry
  await db.execute(sql.raw(tableSql(t.page, r.content_types[fx.names.page]!.system_fields, r.content_types[fx.names.page]!.fields)))
  await db.execute(sql.raw(tableSql(t.card, r.paragraph_types[fx.names.card]!.system_fields, r.paragraph_types[fx.names.card]!.fields)))
  await db.execute(sql.raw(tableSql(t.inner, r.paragraph_types[fx.names.inner]!.system_fields, r.paragraph_types[fx.names.inner]!.fields)))
  await db.execute(sql.raw(tableSql(t.tag, r.taxonomy_types[fx.names.tag]!.system_fields, r.taxonomy_types[fx.names.tag]!.fields)))
  const bp = await db.execute(
    sql`INSERT INTO base_paths (name, path) VALUES (${fx.basePath}, ${fx.basePath}) ON CONFLICT (path) DO UPDATE SET name = EXCLUDED.name RETURNING id`
  )
  basePathId = (bp.rows[0] as { id: string }).id
}, 30_000)

afterAll(async () => {
  await dropTables()
  if (seededMedia.length > 0) {
    await db.execute(sql`DELETE FROM media WHERE id = ANY(${sql.param(seededMedia)}::uuid[])`)
  }
})

describe('createMediaReferenceCounter', () => {
  const counter = () => createMediaReferenceCounter(db, fx.registry)

  it('counts one item once across top-level and nested paragraphs', async () => {
    // MUTATION: count slots (COUNT(*) without DISTINCT). This item holds m three times.
    const m = await insertMedia()
    const page = await insertPage(m)
    const card = await insertCard(page, 'cards', m)
    await insertParagraph(db, t.inner, { parentId: card, parentType: t.card, parentField: 'inner', order: 0, values: { inner_file: m } })
    expect((await counter().count([m])).get(m)).toBe(1)
  })

  it('counts distinct items', async () => {
    const m = await insertMedia()
    await insertPage(m)
    await insertPage(m)
    expect((await counter().count([m])).get(m)).toBe(2)
  })

  it('counts media held only in a nested paragraph', async () => {
    // MUTATION: stop the walk at one paragraph level.
    const m = await insertMedia()
    const page = await insertPage()
    const card = await insertCard(page, 'extras', null)
    await insertParagraph(db, t.inner, { parentId: card, parentType: t.card, parentField: 'inner', order: 0, values: { inner_file: m } })
    expect((await counter().count([m])).get(m)).toBe(1)
  })

  it('ignores a paragraph row whose owner row is gone', async () => {
    // MUTATION: trust parent_id without joining the owner row.
    const m = await insertMedia()
    await insertCard(randomUUID(), 'cards', m)
    expect((await counter().count([m])).get(m)).toBe(0)
  })

  it('ignores a paragraph row under a field the parent type does not declare', async () => {
    // MUTATION: join without parent_field.
    const m = await insertMedia()
    const page = await insertPage()
    await insertCard(page, 'dropped', m)
    expect((await counter().count([m])).get(m)).toBe(0)
  })

  it('counts a paragraph row whatever its parent_type says, as the reads that show it do', async () => {
    // MUTATION: also match parent_type in the join. Content reads find
    // paragraph rows by parent_id and parent_field only, so a row with a stale
    // parent_type is still shown; counting it 0 would let its image be deleted.
    const m = await insertMedia()
    const page = await insertPage()
    await insertParagraph(db, t.card, { parentId: page, parentType: 'renamed_table', parentField: 'cards', order: 0, values: { card_image: m } })
    expect((await counter().count([m])).get(m)).toBe(1)
  })

  it('counts taxonomy owners', async () => {
    const m = await insertMedia()
    await db.execute(sql`INSERT INTO ${sql.raw(`"${t.tag}"`)} (name, published, icon) VALUES ('muint', true, ${m})`)
    expect((await counter().count([m])).get(m)).toBe(1)
  })

  it('maps unreferenced ids to 0', async () => {
    const m = await insertMedia()
    const counts = await counter().count([m])
    expect(counts.has(m)).toBe(true)
    expect(counts.get(m)).toBe(0)
  })

  it('isReferenced matches exactly the held media', async () => {
    // MUTATION: an unfiltered or inverted condition returns both ids or neither.
    const held = await insertMedia()
    const unheld = await insertMedia()
    await insertPage(held)
    const r = await db.execute(
      sql`SELECT id FROM media WHERE id = ANY(${sql.param([held, unheld])}::uuid[]) AND ${counter().isReferenced(sql.raw('media.id'))}`
    )
    expect((r.rows as Array<{ id: string }>).map((row) => row.id)).toEqual([held])
  })

  it('needs no tables for a registry without media fields', async () => {
    // MUTATION: emit an empty UNION. Postgres rejects it; there must be no query at all.
    const plain = buildSchemaRegistry(
      [
        parseOrThrow(
          { name: 'taxonomy--muintplain_tag', label: 'Tag', type: 'taxonomy-type', fields: [{ name: 'name', label: 'Name', type: 'text/plain', required: false }] },
          'taxonomy-type'
        ),
      ],
      { base_paths: [] },
      testParsedSchema.roles
    )
    const m = await insertMedia()
    const plainCounter = createMediaReferenceCounter(db, plain)
    expect((await plainCounter.count([m])).get(m)).toBe(0)
    const r = await db.execute(sql`SELECT id FROM media WHERE id = ${m} AND ${plainCounter.isReferenced(sql.raw('media.id'))}`)
    expect(r.rows).toHaveLength(0)
  })
})

// The count query binds its ids as one uuid[] parameter, and the orphaned
// filter inlines the whole path union. Both must also build and run through
// Drizzle's neon-http session. neonHttpOver sends the statements to the test
// database over node-postgres, so this covers Drizzle's neon-http query
// building, not @neondatabase/serverless's own parameter encoding.
describe('createMediaReferenceCounter through the neon-http session', () => {
  it('counts through the neon-http session', async () => {
    // MUTATION: build the query with a node-postgres-only API (db.query).
    const m = await insertMedia()
    const page = await insertPage(m)
    await insertCard(page, 'cards', m)
    const counts = await createMediaReferenceCounter(neonHttpOver(db), fx.registry).count([m])
    expect(counts.get(m)).toBe(1)
  })

  it('filters held media through the neon-http session', async () => {
    const held = await insertMedia()
    const unheld = await insertMedia()
    await insertPage(held)
    const neon = neonHttpOver(db)
    const r = await neon.execute(
      sql`SELECT id FROM media WHERE id = ANY(${sql.param([held, unheld])}::uuid[]) AND ${createMediaReferenceCounter(neon, fx.registry).isReferenced(sql.raw('media.id'))}`
    )
    expect((r.rows as Array<{ id: string }>).map((row) => row.id)).toEqual([held])
  })
})
