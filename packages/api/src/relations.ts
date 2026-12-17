import crypto from 'node:crypto'
import { sql, type SQL } from 'drizzle-orm'
import type { ParsedField, ParsedParagraphType, SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { relationCardinality, type Cardinality } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { NOW } from './db-now.js'
import { hasSqlState } from './sql-state.js'
import { paragraphTypeOf } from './relation-input.js'
import type { MediaReferenceCounter } from './media-usage.js'
import type { MediaUrlResolver } from './media-url.js'

// ─── Relation persistence ─────────────────────────────────────────────────────
//
// Owns paragraph/junction/reference/media relation table SQL — both the write
// side (persist/delete below) and the read side (descriptors + resolvers further
// down). Media reference counts are not kept here: they are derived from the
// stored rows when media is read (media-usage.ts). The repository's
// resolveRows() drives the read resolvers.

export function quoteIdent(name: string): string {
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error(`Unsafe identifier: ${name}`)
  return `"${name}"`
}

// A paragraph type's own paragraph fields — the one level of nesting ADR
// core/0005 permits. Empty without a registry, which is how callers that have no
// nesting to persist opt out.
function nestedParagraphFields(
  pType: ParsedParagraphType,
  registry?: SchemaRegistry
): Array<{ fieldName: string; nType: ParsedParagraphType; field: ParsedField }> {
  if (!registry) return []
  const out: Array<{ fieldName: string; nType: ParsedParagraphType; field: ParsedField }> = []
  for (const f of pType.fields) {
    if (f.db_column !== null) continue
    const nType = paragraphTypeOf(f, registry)
    if (nType) out.push({ fieldName: f.name, nType, field: f })
  }
  return out
}

// Ids of the paragraph rows currently stored for one field of one parent.
async function fetchParagraphRowIds(
  db: DrizzlePostgresInstance,
  pType: ParsedParagraphType,
  itemId: string,
  fieldName: string
): Promise<string[]> {
  const tbl = sql.raw(quoteIdent(pType.db.table_name))
  const result = await db.execute(
    sql`SELECT id FROM ${tbl} WHERE parent_id = ${itemId} AND parent_field = ${fieldName}`
  )
  return (result.rows as Record<string, unknown>[])
    .map((r) => r['id'])
    .filter((id): id is string => typeof id === 'string')
}

// Ids of every paragraph row an item owns: the rows of its paragraph fields and,
// one level down (ADR core/0005), the rows nested inside those. Rows of
// different paragraph tables mix in one list; their UUIDs do not collide.
// One query per paragraph field, and one per nested field covering all of that
// field's parent rows at once.
export async function ownParagraphRowIds(
  db: DrizzlePostgresInstance,
  registry: SchemaRegistry,
  fields: ParsedField[],
  itemId: string
): Promise<string[]> {
  const ids: string[] = []
  for (const f of fields) {
    const pType = paragraphTypeOf(f, registry)
    if (!pType) continue
    const rowIds = await fetchParagraphRowIds(db, pType, itemId, f.name)
    ids.push(...rowIds)
    if (rowIds.length === 0) continue
    for (const n of nestedParagraphFields(pType, registry)) {
      const result = await db.execute(
        sql`SELECT id FROM ${sql.raw(quoteIdent(n.nType.db.table_name))} WHERE parent_id = ANY(${sql.param(rowIds)}::uuid[]) AND parent_field = ${n.fieldName}`
      )
      for (const r of result.rows as Record<string, unknown>[]) {
        if (typeof r['id'] === 'string') ids.push(r['id'])
      }
    }
  }
  return ids
}

// Replaces every paragraph row for one field of one parent (delete + reinsert).
//
// `registry` enables one level of paragraph nesting (ADR core/0005): a nested
// paragraph field has no column on its parent's table, so without this its items
// were silently dropped on write. Nested rows hang off the *paragraph* row's id,
// and are torn down with it so the delete+reinsert cannot orphan them.
//
// Every statement is built up front (row ids are generated here) and runs in
// one transaction under the field's lock, like persistJunctionField (#90). A
// second save of the same field waits for the first to commit, then replaces
// its rows, so the item never keeps rows from both (#131).
//
// The lock only orders saves that overlap. A save that passed the route's
// existence check before the item was deleted can run after the delete and
// its paragraph cleanup have committed (#133). So the transaction ends by
// deleting the rows it just inserted when the item (`parentType`'s row) no
// longer exists. That is one more statement rather than a branch, because a
// Neon HTTP batch cannot branch. A delete that removes the row before its
// paragraphs, and commits after this check, removes the rows itself: its
// cleanup takes this field's lock and waits. A delete that removes the
// paragraphs first (an item one of whose own paragraphs refers back to it) can
// still lose this race, and leave the rows saved between its two steps.
//
// Returns whether the item still existed at the end of the save, so a route can
// answer 404 rather than report a save that kept nothing (#145).
export async function persistParagraphField(
  db: DrizzlePostgresInstance,
  itemId: string,
  parentType: string,
  fieldName: string,
  pType: ParsedParagraphType,
  items: unknown[],
  registry?: SchemaRegistry
): Promise<boolean> {
  const parent = sql.raw(quoteIdent(parentType))
  const deletes = paragraphDeleteStatements(pType, sql`parent_id = ${itemId}`, fieldName, registry)
  const inserts = paragraphInsertStatements(itemId, parentType, fieldName, pType, items, registry)
  const parentGone = sql`parent_id = ${itemId} AND NOT EXISTS (SELECT 1 FROM ${parent} WHERE id = ${itemId})`
  const removeIfParentGone = inserts.length > 0 ? paragraphDeleteStatements(pType, parentGone, fieldName, registry) : []
  const results = await runInOneTransaction(db, [
    paragraphFieldLock(itemId, fieldName),
    ...deletes,
    ...inserts,
    ...removeIfParentGone,
    sql`SELECT EXISTS (SELECT 1 FROM ${parent} WHERE id = ${itemId}) AS present`,
  ])
  return results[results.length - 1]![0]!['present'] === true
}

// The INSERTs that store one paragraph field's items under `parentId`, nested
// items included. Each item gets a fresh row id.
export function paragraphInsertStatements(
  parentId: string,
  parentType: string,
  fieldName: string,
  pType: ParsedParagraphType,
  items: unknown[],
  registry?: SchemaRegistry
): SQL[] {
  const rowsByTable = new Map<string, Array<Record<string, unknown>>>()
  collectParagraphRows(parentId, parentType, fieldName, pType, items, registry, rowsByTable)
  return [...rowsByTable].flatMap(([table, rows]) => insertRowsStatements(table, rows))
}

// Deletes all paragraph rows for one field of one parent (used when the parent is
// being deleted — paragraph rows have no FK/cascade back to their parent, so they'd
// leak otherwise). Takes the same lock as persistParagraphField, so a save
// running at the same time finishes first or waits.
export async function deleteParagraphField(
  db: DrizzlePostgresInstance,
  itemId: string,
  fieldName: string,
  pType: ParsedParagraphType,
  registry?: SchemaRegistry
): Promise<void> {
  const deletes = paragraphDeleteStatements(pType, sql`parent_id = ${itemId}`, fieldName, registry)
  await runInOneTransaction(db, [
    paragraphFieldLock(itemId, fieldName),
    ...deletes,
  ])
}

// DELETEs for one paragraph field's rows under the parents `parentFilter`
// selects: nested rows first, while their parent rows still exist to find them
// by.
function paragraphDeleteStatements(
  pType: ParsedParagraphType,
  parentFilter: SQL,
  fieldName: string,
  registry?: SchemaRegistry
): SQL[] {
  const tbl = sql.raw(quoteIdent(pType.db.table_name))
  const own = sql`${parentFilter} AND parent_field = ${fieldName}`
  const statements: SQL[] = []
  for (const n of nestedParagraphFields(pType, registry)) {
    statements.push(
      ...paragraphDeleteStatements(n.nType, sql`parent_id IN (SELECT id FROM ${tbl} WHERE ${own})`, n.fieldName, registry)
    )
  }
  statements.push(sql`DELETE FROM ${tbl} WHERE ${own}`)
  return statements
}

// The rows one paragraph field's items store, nested items included, grouped by
// table.
function collectParagraphRows(
  parentId: string,
  parentType: string,
  fieldName: string,
  pType: ParsedParagraphType,
  items: unknown[],
  registry: SchemaRegistry | undefined,
  rowsByTable: Map<string, Array<Record<string, unknown>>>
): void {
  const nested = nestedParagraphFields(pType, registry)
  for (let i = 0; i < items.length; i++) {
    const pItem = items[i] as Record<string, unknown>
    const rowId = crypto.randomUUID()
    const data: Record<string, unknown> = {
      id: rowId,
      parent_id: parentId,
      parent_type: parentType,
      parent_field: fieldName,
      order: i,
      created_at: NOW,
      updated_at: NOW,
    }
    for (const pf of pType.fields) {
      if (!pf.db_column || pf.db_column.junction) continue
      data[pf.db_column.column_name] = pItem[pf.name] ?? null
    }
    const rows = rowsByTable.get(pType.db.table_name) ?? []
    rows.push(data)
    rowsByTable.set(pType.db.table_name, rows)

    for (const n of nested) {
      collectParagraphRows(rowId, pType.db.table_name, n.fieldName, n.nType, paragraphItems(n.field, pItem[n.fieldName]), registry, rowsByTable)
    }
  }
}

// Postgres's limit on one statement's bind parameters.
const MAX_BIND_PARAMS = 65535

// INSERTs for rows of one paragraph table, as few as the bind-parameter limit
// allows: each row binds at most one parameter per key. Every row of a table
// has the same keys, in the same order, since collectParagraphRows builds them
// from its type.
function insertRowsStatements(table: string, rows: Array<Record<string, unknown>>): SQL[] {
  const keys = Object.keys(rows[0]!)
  const cols = sql.join(keys.map((k) => sql.raw(quoteIdent(k))), sql`, `)
  const perStatement = Math.floor(MAX_BIND_PARAMS / keys.length)
  const statements: SQL[] = []
  for (let start = 0; start < rows.length; start += perStatement) {
    const values = sql.join(
      rows.slice(start, start + perStatement).map((row) => sql`(${sql.join(Object.values(row).map((v) => sql`${v}`), sql`, `)})`),
      sql`, `
    )
    statements.push(sql`INSERT INTO ${sql.raw(quoteIdent(table))} (${cols}) VALUES ${values}`)
  }
  return statements
}

// A transaction-scoped advisory lock on one key: held until the transaction
// that takes it ends.
function itemLock(key: string): SQL {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
}

// The lock on one paragraph field of one parent. Keyed on the parent and the
// field, not the paragraph table, so writers that resolve the field to
// different paragraph types (mid-deploy, after a schema change) still exclude
// each other. Parent ids are UUIDs, unique across tables.
function paragraphFieldLock(parentId: string, fieldName: string): SQL {
  return itemLock(`paragraph:${parentId.toLowerCase()}:${fieldName}`)
}

// Replaces an item's links for one many-to-many field. A repeated id is stored once, at its first
// position; UUIDs compare case-insensitively, as Postgres stores them. With an
// order column, each link keeps its position in the list (#57). All links go in
// one INSERT: one round trip, however long the list.
//
// The delete and insert run in one transaction that first takes an advisory
// lock on this item's links. A second save of the same item waits there until
// the first commits, and its delete then sees the first save's links, so the
// item ends with the last save's list rather than a mix of both (#90). Neon's
// HTTP driver has no interactive transactions, so there the three statements go
// as one batch, which Neon runs as a single transaction. Each statement must
// see what committed while the lock was held, so both paths ask for READ
// COMMITTED rather than trust the database's default: under REPEATABLE READ the
// snapshot would be taken before the lock wait.
// ON CONFLICT DO NOTHING stays as a backstop for a writer that doesn't take the
// lock, such as an older instance during a deploy.
//
// Returns whether the item (`ownerTable`'s row) still existed at the end of the
// save, as persistParagraphField does (#145). An item deleted before the save
// ran fails the insert's foreign key; that is reported as gone too.
export async function persistJunctionField(
  db: DrizzlePostgresInstance,
  itemId: string,
  ownerTable: string,
  junction: JunctionTable,
  relatedIds: string[]
): Promise<boolean> {
  const present = sql`SELECT EXISTS (SELECT 1 FROM ${sql.raw(quoteIdent(ownerTable))} WHERE id = ${itemId}) AS present`
  try {
    const results = await runInOneTransaction(db, [
      itemLock(`${junction.table_name}:${itemId.toLowerCase()}`),
      sql`DELETE FROM ${sql.raw(quoteIdent(junction.table_name))} WHERE ${sql.raw(quoteIdent(junction.left_column))} = ${itemId}`,
      ...junctionInsertStatements(junction, itemId, relatedIds),
      present,
    ])
    return results[results.length - 1]![0]!['present'] === true
  } catch (err) {
    // The other side of the foreign key, a linked item deleted meanwhile, is
    // still an error.
    if (hasSqlState(err, '23503') && (await db.execute(present)).rows[0]!['present'] !== true) return false
    throw err
  }
}

type JunctionTable = { table_name: string; left_column: string; right_column: string; order_column: boolean }

// The INSERT that links `itemId` to `relatedIds`, in order; none for an empty
// list. A repeated id is stored once, at its first position.
export function junctionInsertStatements(junction: JunctionTable, itemId: string, relatedIds: string[]): SQL[] {
  const tbl = sql.raw(quoteIdent(junction.table_name))
  const left = sql.raw(quoteIdent(junction.left_column))
  const right = sql.raw(quoteIdent(junction.right_column))
  const seen = new Set<string>()
  const ids = relatedIds.filter((id) => {
    const key = id.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (ids.length === 0) return []
  const rows = sql.join(
    ids.map((rid, position) =>
      junction.order_column ? sql`(${itemId}, ${rid}, ${position})` : sql`(${itemId}, ${rid})`
    ),
    sql`, `
  )
  return [
    junction.order_column
      ? sql`INSERT INTO ${tbl} (${left}, ${right}, "order") VALUES ${rows} ON CONFLICT DO NOTHING`
      : sql`INSERT INTO ${tbl} (${left}, ${right}) VALUES ${rows} ON CONFLICT DO NOTHING`,
  ]
}

// Runs statements in order in one READ COMMITTED transaction and returns each
// statement's rows: a batch on Neon HTTP (the one driver with batch()), an
// interactive transaction on node-postgres. The node-postgres path needs a
// Pool, as Drizzle's transaction() does: on a single Client, concurrent calls
// would share one session.
export async function runInOneTransaction(
  db: DrizzlePostgresInstance,
  statements: SQL[]
): Promise<Array<Array<Record<string, unknown>>>> {
  if ('batch' in db) {
    const [first, ...rest] = [sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`, ...statements].map((s) => db.execute(s))
    const results = (await db.batch([first!, ...rest])) as unknown as Array<{ rows: Array<Record<string, unknown>> }>
    return results.slice(1).map((r) => r.rows)
  }
  return db.transaction(
    async (tx) => {
      const out: Array<Array<Record<string, unknown>>> = []
      for (const s of statements) out.push((await tx.execute(s)).rows as Array<Record<string, unknown>>)
      return out
    },
    { isolationLevel: 'read committed' }
  )
}

// How every read lists an item's links: by the position saved with each link,
// then by the linked id. The id breaks ties between links saved before
// positions were (all 0), and orders a table without an order column, so a
// list reads the same way every time.
export function junctionOrderBy(junction: { right_column: string; order_column: boolean }): SQL {
  const right = sql.raw(quoteIdent(junction.right_column))
  return junction.order_column ? sql` ORDER BY "order" ASC, ${right} ASC` : sql` ORDER BY ${right} ASC`
}

// Keeps each key's first item, in order. A link stored twice (rows written
// before duplicates were dropped) then reads once, at its first position.
export function firstOfEach<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const k = key(item)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

// ─── Relation descriptors and resolution (read side) ──────────────────────────
//
// Relation read resolution. These were lifted out of the repository so that all
// paragraph/junction/reference/media table SQL lives in one module alongside the
// write persistence above. The repository's resolveRows() calls into here.

export type ParagraphRelationDef = {
  type: 'paragraph'
  table: string
  // 'one' reads as the single row (or null); 'many' as the ordered list.
  cardinality: Cardinality
}

export type ReferenceRelationDef = {
  type: 'reference'
  table: string
  fk_column: string
}

export type JunctionRelationDef = {
  type: 'junction'
  table: string
  junction_table: string
  left_column: string
  right_column: string
  // Only ordered junctions have an "order" column (db codegen emits it only when
  // order_column is true) — the resolver must not ORDER BY it otherwise.
  order_column: boolean
}

/** How resolved media rows are presented: urls builds each address and drops
 *  storage_key; counter fills reference_count (GraphQL passes none, its Media
 *  type has no reference_count). */
export type MediaRead = { urls: MediaUrlResolver; counter?: MediaReferenceCounter }

export type MediaRelationDef = {
  type: 'media'
  fk_column: string
}

export type RelationDef =
  | ParagraphRelationDef
  | ReferenceRelationDef
  | JunctionRelationDef
  | MediaRelationDef

// A 'one' relation reads as its single row (or null); a 'many' relation as the
// list. Rows arrive ordered by "order", so a 'one' field holding legacy extra
// rows reads its lowest-order row.
export function oneOrMany<T>(cardinality: Cardinality, list: T[]): T | T[] | null {
  return cardinality === 'one' ? (list[0] ?? null) : list
}

// The rows persistParagraphField stores for one paragraph field's request value.
// A 'one' field carries an object (or null), a 'many' field an array. Callers
// validate shape first (checkRelationInput), so any other value means "none".
export function paragraphItems(field: ParsedField, value: unknown): unknown[] {
  if (relationCardinality(field) === 'one') {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? [value] : []
  }
  return Array.isArray(value) ? value : []
}

// Derives a content type's relations map from its parsed fields, so paragraph/
// reference/media fields are actually resolved instead of silently dropped.
// Junction and foreign_key info is already on each field's db_column; paragraph
// fields store their target table on the paragraph type, hence the registry.
export function buildRelationsMap(
  fields: ParsedField[],
  registry: SchemaRegistry
): Record<string, RelationDef> {
  const relations: Record<string, RelationDef> = {}

  for (const field of fields) {
    if (field.field_type === 'image' || field.field_type === 'video' || field.field_type === 'file') {
      if (!field.db_column) continue
      relations[field.name] = { type: 'media', fk_column: field.db_column.column_name }
    } else if (field.field_type === 'paragraph') {
      const ref = (field.ui_component as { ref?: string }).ref
      const pType = ref ? registry.paragraph_types[ref] : undefined
      if (!pType) continue
      relations[field.name] = {
        type: 'paragraph',
        table: pType.db.table_name,
        cardinality: relationCardinality(field) ?? 'many',
      }
    } else if (field.field_type === 'reference') {
      if (!field.db_column) continue
      if (field.db_column.junction) {
        const j = field.db_column.junction
        relations[field.name] = {
          type: 'junction',
          table: j.right_table,
          junction_table: j.table_name,
          left_column: j.left_column,
          right_column: j.right_column,
          order_column: j.order_column,
        }
      } else if (field.db_column.foreign_key) {
        relations[field.name] = {
          type: 'reference',
          table: field.db_column.foreign_key.table,
          fk_column: field.db_column.column_name,
        }
      }
    }
  }

  return relations
}

function groupBy<T extends Record<string, unknown>>(
  items: T[],
  key: string
): Record<string, T[]> {
  const result: Record<string, T[]> = {}
  for (const item of items) {
    const k = String(item[key])
    if (!result[k]) result[k] = []
    result[k]!.push(item)
  }
  return result
}

// A reference/media pass resolves the FK IN PLACE: the resolved object replaces
// the raw id under the same storage column. Nothing is deleted — a field whose
// label differs from its storage column still keeps that column name; toLabels
// applies the label downstream, after resolution.
//
// The same row object really does recur: reference/junction targets are cached by
// `table:id`, so two parents can receive ONE shared object, and the GraphQL
// dataloaders deliberately do not memoize by parent identity ("rows are mutated and
// may recur across nesting levels", dataloaders.ts). So a row that already holds a
// resolved object under the column is skipped, which makes the pass idempotent —
// see needsFkResolution below.
function needsFkResolution(row: Record<string, unknown>, fkColumn: string): boolean {
  // Resolved IN PLACE: the object sits under the column where the raw id was,
  // so an object (never a bare id) means this row is already done. A null
  // stays null on a second pass, which costs nothing — an empty FK list issues
  // no query.
  const current = row[fkColumn]
  return !(typeof current === 'object' && current !== null)
}

// Fully resolves a relation field on a batch of rows: paragraph → ordered rows,
// reference → the target row, junction → target rows, media → the media row.
// The cache (keyed table:id) dedupes target lookups within a request.
//
// `publishedOnly` (default false, preserving prior behavior for admin callers)
// adds `AND published = true` to the reference/junction target-row SELECTs.
// Reference and junction targets are always content or taxonomy tables, which
// always carry a `published` boolean system field — see CONTENT_SYSTEM_FIELDS /
// TAXONOMY_SYSTEM_FIELDS in packages/core/src/parser/parseSchema.ts. Paragraph
// and media targets are deliberately excluded: paragraph rows are owned by
// their parent (no independent publish state) and media rows have no
// `published` column at all.
export async function resolveRelationField(
  db: DrizzlePostgresInstance,
  rows: Record<string, unknown>[],
  fieldName: string,
  rel: RelationDef,
  cache: Map<string, unknown>,
  // Required, so the type checker finds every caller: resolved media must
  // carry the address built from its storage key (docs/adr/api/0016).
  media: MediaRead,
  publishedOnly = false
): Promise<void> {
  if (rows.length === 0) return

  // Deduped by object identity: one batch can hold the same row object twice
  // (see needsFkResolution above). Resolving it twice would be harmless —
  // resolution is idempotent — but redundant, so this dedupe just avoids that
  // repeat work. The caller's array is left untouched — the GraphQL dataloader
  // maps over it to build its results.
  const batch = [...new Set(rows)]

  if (rel.type === 'paragraph') {
    const parentIds = batch.map((r) => r['id'] as string)
    const inList = sql.join(parentIds.map((id) => sql`${id}`), sql`, `)
    // Scoped by parent_field as well as parent_id: two paragraph fields of the
    // same paragraph type share one table, so filtering on the parent alone
    // hands each field the other's rows.
    const result = await db.execute(
      sql`SELECT * FROM ${sql.raw(quoteIdent(rel.table))} WHERE parent_id IN (${inList}) AND parent_field = ${fieldName} ORDER BY "order" ASC, id ASC`
    )
    const byParent = groupBy(result.rows as Record<string, unknown>[], 'parent_id')
    for (const row of batch) {
      row[fieldName] = oneOrMany(rel.cardinality, byParent[row['id'] as string] ?? [])
    }
  } else if (rel.type === 'reference') {
    // Resolved IN PLACE, under the storage column. The column is a field's
    // internal identity, and toLabels applies whichever label the response
    // speaks. Writing under the field's name instead moved the value out of the
    // column, so any version labelling that column differently lost it.
    const pending = batch.filter((r) => needsFkResolution(r, rel.fk_column))
    if (pending.length === 0) return

    const fkValues = pending.map((r) => r[rel.fk_column] as string).filter(Boolean)
    if (fkValues.length === 0) {
      for (const row of pending) row[rel.fk_column] = null
      return
    }
    const unique = [...new Set(fkValues)]
    const uncached = unique.filter((id) => !cache.has(`${rel.table}:${id}`))
    if (uncached.length > 0) {
      const inList = sql.join(uncached.map((id) => sql`${id}`), sql`, `)
      const publishedCond = publishedOnly ? sql` AND published = true` : sql``
      const result = await db.execute(
        sql`SELECT * FROM ${sql.raw(quoteIdent(rel.table))} WHERE id IN (${inList})${publishedCond}`
      )
      for (const item of result.rows as Record<string, unknown>[]) {
        cache.set(`${rel.table}:${item['id']}`, item)
      }
    }
    for (const row of pending) {
      const fkVal = row[rel.fk_column] as string
      row[rel.fk_column] = fkVal ? (cache.get(`${rel.table}:${fkVal}`) ?? null) : null
    }
  } else if (rel.type === 'junction') {
    const parentIds = batch.map((r) => r['id'] as string)
    const inList = sql.join(parentIds.map((id) => sql`${id}`), sql`, `)
    const junctionResult = await db.execute(
      sql`SELECT * FROM ${sql.raw(quoteIdent(rel.junction_table))} WHERE ${sql.raw(quoteIdent(rel.left_column))} IN (${inList})${junctionOrderBy(rel)}`
    )
    const jRows = junctionResult.rows as Record<string, unknown>[]
    const rightIds = [...new Set(jRows.map((r) => r[rel.right_column] as string))]
    const uncached = rightIds.filter((id) => !cache.has(`${rel.table}:${id}`))
    if (uncached.length > 0) {
      const rightInList = sql.join(uncached.map((id) => sql`${id}`), sql`, `)
      const publishedCond = publishedOnly ? sql` AND published = true` : sql``
      const entitiesResult = await db.execute(
        sql`SELECT * FROM ${sql.raw(quoteIdent(rel.table))} WHERE id IN (${rightInList})${publishedCond}`
      )
      for (const item of entitiesResult.rows as Record<string, unknown>[]) {
        cache.set(`${rel.table}:${item['id']}`, item)
      }
    }
    const byLeft = groupBy(jRows, rel.left_column)
    for (const row of batch) {
      const jEntries = firstOfEach(byLeft[row['id'] as string] ?? [], (jr) => jr[rel.right_column] as string)
      row[fieldName] = jEntries
        .map((jr) => cache.get(`${rel.table}:${jr[rel.right_column] as string}`))
        .filter(Boolean)
    }
  } else if (rel.type === 'media') {
    // Resolved IN PLACE, under the storage column — see the reference branch's
    // comment above.
    const pending = batch.filter((r) => needsFkResolution(r, rel.fk_column))
    if (pending.length === 0) return

    const fkValues = pending.map((r) => r[rel.fk_column] as string).filter(Boolean)
    if (fkValues.length === 0) {
      for (const row of pending) row[rel.fk_column] = null
      return
    }
    const unique = [...new Set(fkValues)]
    const uncached = unique.filter((id) => !cache.has(`media:${id}`))
    if (uncached.length > 0) {
      const inList = sql.join(uncached.map((id) => sql`${id}`), sql`, `)
      const result = await db.execute(sql`SELECT * FROM "media" WHERE id IN (${inList})`)
      const items = (result.rows as { id: string; url: string; storage_key?: string | null }[]).map(
        (row) => media.urls.present(row) as Record<string, unknown>
      )
      // The stored column is never returned: counts are derived (media-usage.ts).
      const counts = media.counter ? await media.counter.count(items.map((m) => m['id'] as string)) : null
      for (const item of items) {
        if (counts) item['reference_count'] = counts.get(item['id'] as string) ?? 0
        cache.set(`media:${item['id']}`, item)
      }
    }
    for (const row of pending) {
      const fkVal = row[rel.fk_column] as string
      row[rel.fk_column] = fkVal ? (cache.get(`media:${fkVal}`) ?? null) : null
    }
  }
}

// Populates paragraph/junction fields with bare ID arrays when they are not
// explicitly included — they have no column on the owning table, so without this
// they'd be silently absent. Reference fields already carry their bare ID as a
// real column from `SELECT *`, so they need no extra query.
export async function resolveRelationBareIds(
  db: DrizzlePostgresInstance,
  rows: Record<string, unknown>[],
  fieldName: string,
  rel: RelationDef
): Promise<void> {
  if (rows.length === 0) return

  if (rel.type === 'paragraph') {
    const parentIds = rows.map((r) => r['id'] as string)
    const inList = sql.join(parentIds.map((id) => sql`${id}`), sql`, `)
    const result = await db.execute(
      sql`SELECT id, parent_id FROM ${sql.raw(quoteIdent(rel.table))} WHERE parent_id IN (${inList}) AND parent_field = ${fieldName} ORDER BY "order" ASC, id ASC`
    )
    const byParent = groupBy(result.rows as Record<string, unknown>[], 'parent_id')
    for (const row of rows) {
      row[fieldName] = oneOrMany(rel.cardinality, (byParent[row['id'] as string] ?? []).map((r) => r['id']))
    }
  } else if (rel.type === 'junction') {
    const parentIds = rows.map((r) => r['id'] as string)
    const inList = sql.join(parentIds.map((id) => sql`${id}`), sql`, `)
    const result = await db.execute(
      sql`SELECT ${sql.raw(quoteIdent(rel.left_column))} AS left_id, ${sql.raw(quoteIdent(rel.right_column))} AS right_id FROM ${sql.raw(quoteIdent(rel.junction_table))} WHERE ${sql.raw(quoteIdent(rel.left_column))} IN (${inList})${junctionOrderBy(rel)}`
    )
    const byLeft = groupBy(result.rows as Record<string, unknown>[], 'left_id')
    for (const row of rows) {
      row[fieldName] = firstOfEach(byLeft[row['id'] as string] ?? [], (r) => r['right_id'] as string).map((r) => r['right_id'])
    }
  }
}
