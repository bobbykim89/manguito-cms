import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createPostgresAdapter } from '@bobbykim/manguito-cms-db'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import type { ParsedParagraphType } from '@bobbykim/manguito-cms-core'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import { testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import { createDrizzleContentRepository } from '../repositories/content'
import { createMediaRepository } from '../repositories/media'
import { persistParagraphField } from '../relations'

// #104: the system timestamp columns are `timestamp` without a time zone.
// node-postgres sends a JS Date parameter as local time with an offset, and
// the column drops the offset, so a server outside UTC stored its own wall
// clock while column defaults (now()) stored the database session's. On a
// UTC-7 machine the two differed by 7 hours. Every write must land on the
// same clock as the column defaults.
//
// Node applies a TZ assigned at runtime. America/Phoenix is UTC-7 all year.
// Each test file runs in its own process, and afterAll removes it again.
process.env['TZ'] = 'America/Phoenix'

const DB_URL = process.env['DB_URL']
if (!DB_URL) throw new Error('DB_URL must be set in .env.test before running integration tests')

const CONTENT_TABLE = 'content_system_timestamps_test'
const PARAGRAPH_TABLE = 'paragraph_system_timestamps_test'

const PARAGRAPH: ParsedParagraphType = {
  schema_type: 'paragraph-type',
  name: 'paragraph--timestamps',
  label: 'Timestamps',
  source_file: 'paragraph--timestamps.json',
  system_fields: [],
  fields: [],
  db: { table_name: PARAGRAPH_TABLE },
}

const adapter = createPostgresAdapter({ url: DB_URL })
let db: DrizzlePostgresInstance
const mediaIds: string[] = []

beforeAll(async () => {
  await adapter.connect()
  db = adapter.getDb()
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${CONTENT_TABLE}"`))
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${PARAGRAPH_TABLE}"`))
  await db.execute(sql.raw(`CREATE TABLE "${CONTENT_TABLE}" (
    id uuid PRIMARY KEY, slug varchar NOT NULL, title varchar NOT NULL,
    created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`))
  await db.execute(sql.raw(`CREATE TABLE "${PARAGRAPH_TABLE}" (
    id uuid PRIMARY KEY, parent_id uuid NOT NULL, parent_type varchar NOT NULL,
    parent_field varchar NOT NULL, "order" integer NOT NULL,
    created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`))
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS media (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type varchar(50) NOT NULL, url text NOT NULL, mime_type varchar(255) NOT NULL,
      alt text, file_size integer NOT NULL DEFAULT 0,
      width integer, height integer, duration integer,
      reference_count integer NOT NULL DEFAULT 0,
      created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    )`))
})

afterAll(async () => {
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${CONTENT_TABLE}"`))
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${PARAGRAPH_TABLE}"`))
  for (const id of mediaIds) await db.execute(sql`DELETE FROM media WHERE id = ${id}`)
  await adapter.disconnect()
  delete process.env['TZ']
})

// Seconds between each of the row's timestamps and the database's own clock
// for a column default (localtimestamp is now() in the session's time zone).
async function drift(table: string, id: string): Promise<{ created: number; updated: number }> {
  const result = await db.execute(sql`
    SELECT abs(extract(epoch FROM created_at - localtimestamp))::float AS created,
           abs(extract(epoch FROM updated_at - localtimestamp))::float AS updated
    FROM ${sql.raw(`"${table}"`)} WHERE id = ${id}`)
  const row = result.rows[0] as { created: number; updated: number }
  return { created: Number(row.created), updated: Number(row.updated) }
}

describe('system timestamps on a server outside UTC (#104)', () => {
  // Without these the suite would pass whatever the code does: the bug needs
  // the process and the database session on different clocks.
  it('runs with the process seven hours behind the database session', async () => {
    expect(new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset()).toBe(420)
    const result = await db.execute(sql`SELECT extract(timezone FROM now())::int AS offset_seconds`)
    expect((result.rows[0] as { offset_seconds: number }).offset_seconds).not.toBe(-7 * 3600)
  })

  // MUTATION: bind new Date() for created_at/updated_at → both land 7 hours off.
  it('stores content created_at and updated_at on the column defaults\' clock', async () => {
    const repo = createDrizzleContentRepository<{ id: string }>(db, CONTENT_TABLE)
    const created = await repo.create({ slug: 'clock', title: 'Clock' } as never)

    // What the repository returns is the stored text, now on the database's clock.
    const returned = (created as unknown as { created_at: string }).created_at
    expect(Math.abs(Date.parse(`${returned.replace(' ', 'T')}Z`) - Date.now())).toBeLessThan(60_000)

    const afterCreate = await drift(CONTENT_TABLE, created.id)
    expect(afterCreate.created).toBeLessThan(60)
    expect(afterCreate.updated).toBeLessThan(60)

    await db.execute(sql.raw(`UPDATE "${CONTENT_TABLE}" SET updated_at = now() - interval '1 day' WHERE id = '${created.id}'`))
    // MUTATION: bind new Date() for updated_at on update → it lands 7 hours off.
    await repo.update(created.id, { title: 'Clock 2' } as never)
    expect((await drift(CONTENT_TABLE, created.id)).updated).toBeLessThan(60)
  })

  // MUTATION: bind new Date() in the media repository → 7 hours off.
  it('stores media created_at and updated_at on the column defaults\' clock', async () => {
    // No content types: this test reads no reference counts.
    const repo = createMediaRepository(db, buildSchemaRegistry([], { base_paths: [] }, testParsedSchema.roles))
    const item = await repo.create({
      type: 'image', url: 'https://cdn.example/clock.png', mime_type: 'image/png', file_size: 1,
    })
    mediaIds.push(item.id)

    const afterCreate = await drift('media', item.id)
    expect(afterCreate.created).toBeLessThan(60)
    expect(afterCreate.updated).toBeLessThan(60)

    await db.execute(sql`UPDATE media SET updated_at = now() - interval '1 day' WHERE id = ${item.id}`)
    await repo.update(item.id, { alt: 'A clock' })
    expect((await drift('media', item.id)).updated).toBeLessThan(60)
  })

  // MUTATION: bind new Date() for paragraph rows → 7 hours off.
  it('stores paragraph row created_at and updated_at on the column defaults\' clock', async () => {
    // A real parent row and its table, as the routes pass: the save removes
    // its rows again when the parent no longer exists (#133).
    const parentId = crypto.randomUUID()
    await db.execute(sql.raw(`INSERT INTO "${CONTENT_TABLE}" (id, slug, title) VALUES ('${parentId}', 'clock-parent', 'Clock parent')`))
    await persistParagraphField(db, parentId, CONTENT_TABLE, 'sections', PARAGRAPH, [{}])

    const result = await db.execute(sql.raw(`SELECT id FROM "${PARAGRAPH_TABLE}" WHERE parent_id = '${parentId}'`))
    const rowId = (result.rows[0] as { id: string }).id
    const d = await drift(PARAGRAPH_TABLE, rowId)
    expect(d.created).toBeLessThan(60)
    expect(d.updated).toBeLessThan(60)
  })
})
