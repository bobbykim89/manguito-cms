import { sql, type SQL } from 'drizzle-orm'
import type { ParsedField, ParsedParagraphType, SchemaRegistry } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { quoteIdent } from './relations.js'
import { paragraphTypeOf } from './relation-input.js'

// ─── Media usage ──────────────────────────────────────────────────────────────
//
// media.reference_count is derived when media is read, never stored
// (docs/adr/api/0014). It counts the distinct content items and taxonomy terms
// that hold a media id, in a top-level media column or in a media column of any
// paragraph row that hangs off them.
//
// A paragraph row reaches its owner through parent_id and parent_field (the
// parent type's paragraph field), the same two columns the reads that show it
// match on. Each path below joins the parent table on both, so a row left under
// a field the parent type no longer declares, or under an owner row that is
// gone, holds nothing. parent_type is not matched: the reads ignore it, and ids
// are uuids, so joining a table on id already names the parent.

// One way a media column reaches an owning content/taxonomy row.
export type MediaReferencePath = {
  ownerTable: string
  // Paragraph tables from the row holding the media up to the owner, innermost
  // first: hops[i]'s rows sit under hops[i + 1] (or the owner) in parentField.
  hops: Array<{ table: string; parentField: string }>
  // On hops[0].table, or on ownerTable when hops is empty.
  mediaColumn: string
}

function isMediaField(f: ParsedField): boolean {
  return (f.field_type === 'image' || f.field_type === 'video' || f.field_type === 'file') && f.db_column !== null
}

// Media fields include tombstones (removed: true): a tombstone keeps its
// column, and older API versions still serve it.
export function mediaReferencePaths(registry: SchemaRegistry): MediaReferencePath[] {
  const paths: MediaReferencePath[] = []

  // The paragraph type's media columns, and those of the paragraphs nested in
  // it, with `hops` the way from this type's rows up to the owner. The parser
  // rejects paragraph cycles (CIRCULAR_REFERENCE), so this ends.
  const walk = (ownerTable: string, pType: ParsedParagraphType, hops: MediaReferencePath['hops']): void => {
    for (const f of pType.fields) {
      if (isMediaField(f)) paths.push({ ownerTable, hops, mediaColumn: f.db_column!.column_name })
    }
    for (const f of pType.fields) {
      if (f.db_column !== null) continue
      const nested = paragraphTypeOf(f, registry)
      if (nested) walk(ownerTable, nested, [{ table: nested.db.table_name, parentField: f.name }, ...hops])
    }
  }

  const owners = [...Object.values(registry.content_types), ...Object.values(registry.taxonomy_types)]
  for (const owner of owners) {
    const ownerTable = owner.db.table_name
    for (const f of owner.fields) {
      if (isMediaField(f)) paths.push({ ownerTable, hops: [], mediaColumn: f.db_column!.column_name })
    }
    for (const f of owner.fields) {
      if (f.db_column !== null) continue
      const pType = paragraphTypeOf(f, registry)
      if (pType) walk(ownerTable, pType, [{ table: pType.db.table_name, parentField: f.name }])
    }
  }
  return paths
}

// One SELECT per path: (media_id, owner_table, owner_id) for every non-null
// media value the path reaches, narrowed to `ids` when given.
function pathSelect(path: MediaReferencePath, ids: readonly string[] | null): SQL {
  const alias = (i: number) => sql.raw(`h${i}`)
  const ownerAlias = sql.raw('o')
  const holder = path.hops.length > 0 ? alias(0) : ownerAlias
  const column = sql`${holder}.${sql.raw(quoteIdent(path.mediaColumn))}`

  const from: SQL[] = []
  if (path.hops.length === 0) {
    from.push(sql`${sql.raw(quoteIdent(path.ownerTable))} ${ownerAlias}`)
  } else {
    from.push(sql`${sql.raw(quoteIdent(path.hops[0]!.table))} ${alias(0)}`)
    path.hops.forEach((hop, i) => {
      const parent = path.hops[i + 1]
      const parentTable = parent ? parent.table : path.ownerTable
      const parentAlias = parent ? alias(i + 1) : ownerAlias
      const child = alias(i)
      from.push(
        sql`JOIN ${sql.raw(quoteIdent(parentTable))} ${parentAlias} ON ${parentAlias}.id = ${child}.parent_id AND ${child}.parent_field = ${hop.parentField}`
      )
    })
  }

  const filter = ids === null ? sql`` : sql` AND ${column} = ANY(${sql.param([...ids])}::uuid[])`
  return sql`SELECT ${column} AS media_id, ${path.ownerTable}::text AS owner_table, ${ownerAlias}.id AS owner_id FROM ${sql.join(from, sql` `)} WHERE ${column} IS NOT NULL${filter}`
}

function unionOf(paths: MediaReferencePath[], ids: readonly string[] | null): SQL {
  return sql.join(paths.map((p) => pathSelect(p, ids)), sql` UNION ALL `)
}

export type MediaReferenceCounter = {
  // Every input id is a key; unreferenced ids map to 0. No query when ids is
  // empty or the registry has no media columns.
  count(ids: readonly string[]): Promise<Map<string, number>>
  // A boolean condition, true when the media id `mediaIdColumn` names is held
  // by any item.
  isReferenced(mediaIdColumn: SQL): SQL
}

export function createMediaReferenceCounter(db: DrizzlePostgresInstance, registry: SchemaRegistry): MediaReferenceCounter {
  const paths = mediaReferencePaths(registry)

  return {
    async count(ids) {
      const counts = new Map<string, number>(ids.map((id) => [id, 0]))
      if (ids.length === 0 || paths.length === 0) return counts
      const result = await db.execute(
        sql`SELECT media_id, COUNT(*)::int AS n FROM (SELECT DISTINCT media_id, owner_table, owner_id FROM (${unionOf(paths, ids)}) refs) items GROUP BY media_id`
      )
      for (const row of result.rows as Array<{ media_id: string; n: number }>) {
        counts.set(row.media_id, Number(row.n))
      }
      return counts
    },

    isReferenced(mediaIdColumn) {
      if (paths.length === 0) return sql`false`
      return sql`EXISTS (SELECT 1 FROM (${unionOf(paths, null)}) refs WHERE refs.media_id = ${mediaIdColumn})`
    },
  }
}

// The statements that delete media `id`, in order, for one transaction (one
// batch on Neon HTTP, which can't branch, so every condition is in the SQL):
//
// 1. Lock the media row. A save that adds this media takes a key-share lock on
//    it for its foreign-key check, so it waits until this commits and then
//    finds the row gone; a save that already committed is seen below.
// 2. If no item holds the media, release it from the rows that hold it anyway:
//    paragraph rows no item reaches, which the count treats as holding nothing
//    (docs/adr/api/0014). Media foreign keys are RESTRICT (docs/adr/core/0010),
//    so those rows would otherwise refuse the delete although the media is
//    listed as orphaned. A nullable column is cleared, as ON DELETE SET NULL
//    did; a row whose required column holds it is deleted, since no item
//    shows it. Every registered paragraph type is released, not only those an
//    owner path reaches: a type no field embeds any more keeps its table and
//    foreign keys. When no item holds the media, no paragraph row holding it
//    is reachable, so this touches only unreachable rows.
// 3. Delete the media if no item holds it. It returns the id it deleted, so no
//    row means an item holds the media.
//
// A row outside the registry (a column left behind by a declined DROP) is not
// released, and its foreign key refuses step 3.
export function deleteMediaStatements(registry: SchemaRegistry, id: string): SQL[] {
  const paths = mediaReferencePaths(registry)
  const held = paths.length === 0 ? sql`false` : sql`EXISTS (${unionOf(paths, [id])})`
  const releases: SQL[] = []
  for (const pType of Object.values(registry.paragraph_types)) {
    const table = sql.raw(quoteIdent(pType.db.table_name))
    for (const f of pType.fields) {
      if (!isMediaField(f)) continue
      const column = sql.raw(quoteIdent(f.db_column!.column_name))
      releases.push(
        f.db_column!.nullable
          ? sql`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ${id} AND NOT ${held}`
          : sql`DELETE FROM ${table} WHERE ${column} = ${id} AND NOT ${held}`
      )
    }
  }
  return [
    sql`SELECT 1 FROM media WHERE id = ${id} FOR UPDATE`,
    ...releases,
    sql`DELETE FROM media WHERE id = ${id} AND NOT ${held} RETURNING id`,
  ]
}
