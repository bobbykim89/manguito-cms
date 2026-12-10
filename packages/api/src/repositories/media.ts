import crypto from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { NOW } from '../db-now.js'
import { createMediaReferenceCounter, deleteMediaStatements } from '../media-usage.js'
import { runInOneTransaction } from '../relations.js'
import type {
  SchemaRegistry,
  MediaRepository,
  MediaItem,
  CreateMediaInput,
  MediaFindManyOptions,
  PaginatedResult,
} from '@bobbykim/manguito-cms-core'

// The message for a delete refused because an item holds the media, from the
// repository and from the route's own check alike.
export const MEDIA_IN_USE_MESSAGE = 'Cannot delete media that is referenced by content items'

// reference_count is derived from the media columns on every read
// (media-usage.ts, docs/adr/api/0014); the stored column is never returned.
export function createMediaRepository(db: DrizzlePostgresInstance, registry: SchemaRegistry): MediaRepository {
  const TABLE = sql.raw('"media"')
  const counter = createMediaReferenceCounter(db, registry)

  async function withCounts(rows: MediaItem[]): Promise<MediaItem[]> {
    const counts = await counter.count(rows.map((r) => r.id))
    return rows.map((r) => ({ ...r, reference_count: counts.get(r.id) ?? 0 }))
  }

  return {
    async findMany(opts: MediaFindManyOptions = {}): Promise<PaginatedResult<MediaItem>> {
      const { page = 1, per_page = 10, type, orphaned } = opts
      const offset = (page - 1) * per_page

      const conds = []
      if (type) conds.push(sql`type = ${type}`)
      if (orphaned) conds.push(sql`NOT ${counter.isReferenced(sql.raw('"media".id'))}`)

      const where =
        conds.length > 0 ? sql` WHERE ${sql.join(conds, sql` AND `)}` : sql``

      const countResult = await db.execute(sql`SELECT COUNT(*) AS total FROM ${TABLE}${where}`)
      const total = Number(
        (countResult.rows[0] as Record<string, unknown>)?.['total'] ?? 0
      )

      const dataResult = await db.execute(
        sql`SELECT * FROM ${TABLE}${where} ORDER BY created_at DESC LIMIT ${per_page} OFFSET ${offset}`
      )

      const total_pages = Math.ceil(total / per_page)
      return {
        ok: true,
        data: await withCounts(dataResult.rows as MediaItem[]),
        meta: {
          total,
          page,
          per_page,
          total_pages,
          has_next: page < total_pages,
          has_prev: page > 1,
        },
      }
    },

    async findOne(id: string): Promise<MediaItem | null> {
      const result = await db.execute(
        sql`SELECT * FROM ${TABLE} WHERE id = ${id} LIMIT 1`
      )
      if (result.rows.length === 0) return null
      return (await withCounts([result.rows[0] as MediaItem]))[0]!
    },

    async create(data: CreateMediaInput): Promise<MediaItem> {
      const record: Record<string, unknown> = {
        ...data,
        id: crypto.randomUUID(),
        created_at: NOW,
        updated_at: NOW,
      }
      const entries = Object.entries(record).filter(([, v]) => v !== undefined)
      const colsSql = sql.join(entries.map(([k]) => sql.raw(`"${k}"`)), sql`, `)
      const valsSql = sql.join(entries.map(([, v]) => sql`${v}`), sql`, `)

      const result = await db.execute(
        sql`INSERT INTO ${TABLE} (${colsSql}) VALUES (${valsSql}) RETURNING *`
      )
      // Nothing can hold a media id before its row exists.
      return { ...(result.rows[0] as MediaItem), reference_count: 0 }
    },

    async update(id: string, data: Partial<MediaItem>): Promise<MediaItem | null> {
      const record: Record<string, unknown> = { ...data, updated_at: NOW }
      const entries = Object.entries(record).filter(
        ([k, v]) => k !== 'id' && v !== undefined
      )
      if (entries.length === 0) return this.findOne(id)

      const setClauses = sql.join(
        entries.map(([k, v]) => sql`${sql.raw(`"${k}"`)} = ${v}`),
        sql`, `
      )

      const result = await db.execute(
        sql`UPDATE ${TABLE} SET ${setClauses} WHERE id = ${id} RETURNING *`
      )
      if (result.rows.length === 0) return null
      return (await withCounts([result.rows[0] as MediaItem]))[0]!
    },

    // Deletes the media unless an item holds it, releasing it from rows no
    // item reaches (deleteMediaStatements). Media an item holds is refused
    // with MEDIA_IN_USE; a row the registry doesn't know refuses it through
    // its foreign key (23503).
    async delete(id: string): Promise<void> {
      const results = await runInOneTransaction(db, deleteMediaStatements(registry, id))
      const existed = results[0]!.length > 0
      const deleted = results[results.length - 1]!.length > 0
      if (existed && !deleted) {
        throw Object.assign(new Error(MEDIA_IN_USE_MESSAGE), { code: 'MEDIA_IN_USE' })
      }
    },
  }
}
