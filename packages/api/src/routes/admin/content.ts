import { sql } from 'drizzle-orm'
import { findRequiredReferrers, inUseMessage, IN_USE_RACE_MESSAGE, isForeignKeyViolation } from '../../references-in-use.js'
import type { Context, Hono } from 'hono'
import type {
  SchemaRegistry,
  MediaRepository,
  FilterValue,
  ParsedField,
  ParsedParagraphType,
} from '@bobbykim/manguito-cms-core'
import { relationCardinality } from '@bobbykim/manguito-cms-core'
import {
  SORTABLE_FIELDS,
  parsePagination,
  parseInclude,
  parseFilters,
} from '../query-params.js'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import {
  topLevelMediaDelta,
  mergeMediaDeltas,
  applyMediaReferenceDelta,
  type MediaDelta,
} from '../../media-references.js'
import { checkFieldValues, emptyValuesToNull } from '../../field-values.js'
import {
  persistParagraphField,
  deleteParagraphField,
  paragraphFieldMediaIds,
  persistJunctionField,
  junctionOrderBy,
  oneOrMany,
  paragraphItems,
} from '../../relations.js'
import {
  checkRelationInput,
  checkRequiredInParagraphItems,
  findMissingReferences,
  isMissing,
  paragraphTypeOf,
  type RelationInputError,
} from '../../relation-input.js'
import type { createPermissionMiddleware } from '../../middleware/permission.js'
import type { ContentRepos } from '../content.js'
import { isColumnBacked } from '../../field-keys.js'
import { projectRow, type Projectors } from '../../projector.js'
import { createAdminPaths } from '../../paths.js'
import { requireUuidParam } from '../../middleware/uuid-param.js'
import { bodyNotAnObject, readJsonObject } from '../../json-body.js'

// ─── SQL helpers ─────────────────────────────────────────────────────────────

function quoteIdent(name: string): string {
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error(`Unsafe identifier: ${name}`)
  return `"${name}"`
}

// Loads the paragraph rows for one field of one parent, descending into the one
// level of nested paragraph fields ADR core/0005 permits. Scoped by parent_id AND
// parent_field so two paragraph fields sharing a paragraph type never mix — the
// reason this read is not delegated to resolveRelationField.
async function loadParagraphRows(
  db: DrizzlePostgresInstance,
  registry: SchemaRegistry,
  pType: ParsedParagraphType,
  parentId: string,
  fieldName: string
): Promise<Record<string, unknown>[]> {
  const result = await db.execute(
    sql`SELECT * FROM ${sql.raw(quoteIdent(pType.db.table_name))} WHERE parent_id = ${parentId} AND parent_field = ${fieldName} ORDER BY "order" ASC, id ASC`
  )
  const rows = result.rows as Record<string, unknown>[]

  for (const nf of pType.fields) {
    if (nf.db_column !== null) continue
    const nType = paragraphTypeOf(nf, registry)
    if (!nType) continue
    for (const row of rows) {
      row[nf.name] = oneOrMany(
        relationCardinality(nf) ?? 'many',
        await loadParagraphRows(db, registry, nType, row['id'] as string, nf.name)
      )
    }
  }

  return rows
}

// Fills an edit read's relation fields, which the item's own row lacks: each
// paragraph field (an object or null for a 'one' field, a list otherwise) and
// each many-to-many field (its list of linked ids). Shared by the content and
// taxonomy edit reads, so both edit forms load the same data.
//
// This deliberately does NOT reuse the relation module's resolvers: the edit
// read scopes paragraph rows by parent_id AND parent_field, whereas
// resolveRelationField scopes by parent_id only. Two paragraph fields of the
// same paragraph type would be mixed by the resolver.
async function loadRelationsForEdit(
  db: DrizzlePostgresInstance,
  registry: SchemaRegistry,
  fields: ParsedField[],
  id: string,
  row: Record<string, unknown>
): Promise<void> {
  // The fields load together, then land on the row in field order, so the
  // row's keys come out the same way every time.
  const loaded = await Promise.all(
    fields.map(async (f): Promise<[string, unknown] | null> => {
      if (f.db_column === null) {
        const pType = paragraphTypeOf(f, registry)
        if (!pType) return null
        return [f.name, oneOrMany(relationCardinality(f) ?? 'many', await loadParagraphRows(db, registry, pType, id, f.name))]
      }
      if (f.db_column.junction) {
        const j = f.db_column.junction
        const r = await db.execute(
          sql`SELECT ${sql.raw(quoteIdent(j.right_column))} FROM ${sql.raw(quoteIdent(j.table_name))} WHERE ${sql.raw(quoteIdent(j.left_column))} = ${id}${junctionOrderBy(j)}`
        )
        return [f.name, [...new Set(r.rows.map((linked) => (linked as Record<string, unknown>)[j.right_column] as string))]]
      }
      return null
    })
  )
  for (const entry of loaded) if (entry) row[entry[0]] = entry[1]
}

// What a publish check on an update reads: the stored row (label-keyed), with
// the body on top. A required paragraph or many-to-many field lives in its own
// table, not on the row, so when the body leaves one out its stored value is
// loaded here; otherwise it would always read as missing.
async function valuesForPublishCheck(
  db: DrizzlePostgresInstance | undefined,
  registry: SchemaRegistry,
  requiredFields: ParsedField[],
  id: string,
  storedLabels: Record<string, unknown>,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const stored = { ...storedLabels }
  if (db) await loadRelationsForEdit(db, registry, requiredFields.filter((f) => !Object.hasOwn(body, f.name)), id, stored)
  return { ...stored, ...body }
}

// Saves one write's paragraph fields and many-to-many links: every content and
// taxonomy create and update goes through here, so the four routes cannot
// drift apart. A field absent from the body is skipped: an update leaves it
// untouched, and on a create there is nothing stored for it yet.
//
// Then reconciles media reference counts for everything the write committed:
// `topLevel`, the change from the item row the caller already wrote, and each
// paragraph field saved. The changes are merged and applied once, so a media
// id moved between fields cancels out (counts are per item, media-references.ts).
//
// Each field commits on its own, so when a later field fails, the item row and
// the earlier fields stay stored, and their changes are applied before the
// error propagates. A failed paragraph field's transaction rolled back, so the
// item still holds the media its old rows hold: those ids are left out of both
// sides. If they can't be read, no removals are applied, so counts can only end
// up too high, never too low for media still in use.
async function persistRelationFields(
  db: DrizzlePostgresInstance | undefined,
  registry: SchemaRegistry,
  mediaRepo: MediaRepository,
  fields: ParsedField[],
  body: Record<string, unknown>,
  itemId: string,
  ownerTable: string,
  topLevel: MediaDelta
): Promise<void> {
  const committed: MediaDelta[] = [topLevel]
  // The media a failed paragraph field's rows still hold; null if unknown.
  let stillHeld: string[] | null = []
  try {
    if (db) {
      for (const f of fields) {
        if (!Object.hasOwn(body, f.name)) continue
        if (f.db_column === null) {
          const pType = paragraphTypeOf(f, registry)
          if (!pType) continue
          try {
            committed.push(await persistParagraphField(db, itemId, ownerTable, f.name, pType, paragraphItems(f, body[f.name]), registry))
          } catch (err) {
            stillHeld = await paragraphFieldMediaIds(db, itemId, f.name, pType, registry).catch(() => null)
            throw err
          }
        } else if (f.db_column.junction) {
          const value = body[f.name]
          const relatedIds = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
          await persistJunctionField(db, itemId, f.db_column.junction, relatedIds)
        }
      }
    }
  } catch (err) {
    try {
      await applyMediaReferenceDelta(withoutHeld(mergeMediaDeltas(...committed), stillHeld), mediaRepo)
    } catch {
      // The save's own error is the one to report, not this follow-on one.
    }
    throw err
  }
  await applyMediaReferenceDelta(mergeMediaDeltas(...committed), mediaRepo)
}

// A delta without the ids the item still holds, which keep their counts. With
// `held` unknown (null), only the additions are kept.
function withoutHeld(delta: MediaDelta, held: string[] | null): MediaDelta {
  if (held === null) return { added: delta.added, removed: [] }
  const keep = new Set(held)
  return {
    added: delta.added.filter((id) => !keep.has(id)),
    removed: delta.removed.filter((id) => !keep.has(id)),
  }
}

// Removes every paragraph row an item owns, nested rows included, and returns
// the media those rows held as removals, for the caller to release. Paragraph
// rows have no FK back to their parent, so a delete that skipped them would
// leak them.
async function deleteOwnParagraphs(
  db: DrizzlePostgresInstance,
  registry: SchemaRegistry,
  fields: ParsedField[],
  itemId: string
): Promise<MediaDelta[]> {
  const deltas: MediaDelta[] = []
  for (const f of fields) {
    const pType = paragraphTypeOf(f, registry)
    if (!pType) continue
    deltas.push(await deleteParagraphField(db, itemId, f.name, pType, registry))
  }
  return deltas
}

// The media an item's deleted paragraphs held that the item no longer uses,
// when the item itself survives. Counts are per item (media-references.ts), so
// an id the item still holds in a top-level media field stays counted.
function releasedFromParagraphsOnly(paragraphDeltas: MediaDelta[], topLevel: MediaDelta): MediaDelta {
  const stillHeld = new Set(topLevel.removed)
  return { added: [], removed: mergeMediaDeltas(...paragraphDeltas).removed.filter((mediaId) => !stillHeld.has(mediaId)) }
}

// A delete either removed the item or was refused, with the 409's message.
type DeleteOutcome = { ok: true } | { ok: false; message: string }

// Deletes a content item or taxonomy term that exists, with its paragraph rows
// and media references. Both delete routes run it after their 404 check, so
// they refuse and clean up the same way.
async function deleteItemCascade(
  db: DrizzlePostgresInstance | undefined,
  registry: SchemaRegistry,
  mediaRepo: MediaRepository,
  target: {
    typeName: string
    fields: ParsedField[]
    mediaFields: ParsedField[]
    repo: { delete(id: string): Promise<void> }
    id: string
    // The stored row, storage-keyed: its top-level media ids.
    row: Record<string, unknown>
  }
): Promise<DeleteOutcome> {
  const { typeName, fields, mediaFields, repo, id, row } = target

  // Refuse while a required reference still points here (docs/adr/core/0008).
  // The item's own paragraph rows are not uses: they go with it.
  const referrers = db
    ? await findRequiredReferrers(db, registry, typeName, id)
    : { others: [], fromOwnParagraphs: false }
  if (referrers.others.length > 0) return { ok: false, message: inUseMessage(referrers.others) }

  const topLevel = topLevelMediaDelta(mediaFields, row, null)

  // Delete the row FIRST. If a use slipped in after the check, RESTRICT
  // refuses here, before anything else has changed: there are no
  // transactions, so cleaning up first would lose the paragraphs and media
  // counts of an item that then survives. Once the row is gone, its paragraph
  // rows go, and every media reference the item held is released.
  if (!db || !referrers.fromOwnParagraphs) {
    try {
      await repo.delete(id)
    } catch (err) {
      if (isForeignKeyViolation(err)) return { ok: false, message: IN_USE_RACE_MESSAGE }
      throw err
    }
    const paragraphDeltas = db ? await deleteOwnParagraphs(db, registry, fields, id) : []
    await applyMediaReferenceDelta(mergeMediaDeltas(topLevel, ...paragraphDeltas), mediaRepo)
    return { ok: true }
  }

  // The exception: one of the item's own paragraphs refers back to it, and
  // RESTRICT would refuse the row while that paragraph exists. Its paragraphs
  // go first then. The trade-off: a use added between the check and the
  // delete, in this case only, leaves the item without its paragraphs.
  //
  // Not covered: if deleteOwnParagraphs itself fails partway, the fields it
  // finished are gone and the rest remain (each field's rows go in one
  // transaction). Which media the remaining rows still hold is not
  // known without reading them again, so nothing is released and the error
  // propagates. Those counts stay too high, which never orphans media in use.
  const paragraphDeltas = await deleteOwnParagraphs(db, registry, fields, id)
  try {
    await repo.delete(id)
  } catch (err) {
    // The paragraphs are gone, whatever the error, but the item stays.
    await applyMediaReferenceDelta(releasedFromParagraphsOnly(paragraphDeltas, topLevel), mediaRepo)
    if (isForeignKeyViolation(err)) return { ok: false, message: IN_USE_RACE_MESSAGE }
    throw err
  }
  await applyMediaReferenceDelta(mergeMediaDeltas(topLevel, ...paragraphDeltas), mediaRepo)
  return { ok: true }
}

async function lookupBasePathId(db: DrizzlePostgresInstance, pathOrName: string): Promise<string | null> {
  const r = await db.execute(
    sql`SELECT id FROM base_paths WHERE path = ${pathOrName} OR name = ${pathOrName} LIMIT 1`
  )
  return (r.rows[0] as { id: string } | undefined)?.id ?? null
}

// ─── Shared query-param helpers ───────────────────────────────────────────────

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// ─── Validation helpers ───────────────────────────────────────────────────────


function checkRequiredFields(
  fields: ParsedField[],
  data: Record<string, unknown>
): { field: string; message: string }[] {
  return fields
    .filter((f) => f.required && isMissing(data[f.name]))
    .map((f) => ({ field: f.name, message: `${f.label} is required` }))
}

// 422 when a relation value would make the write fail part-way: a shape that
// does not match its cardinality, a paragraph item missing a required field,
// or a reference to an item that does not exist. Runs before any write, so a
// refused request changes nothing. Each category has its own message.
async function relationInputError(
  c: Context,
  fields: ParsedField[],
  body: Record<string, unknown>,
  registry: SchemaRegistry,
  db: DrizzlePostgresInstance | undefined
): Promise<Response | null> {
  const refuse = (message: string, details: RelationInputError[]) =>
    c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message, details } }, 422)

  const shape = checkRelationInput(fields, body, registry)
  if (shape.length > 0) return refuse('Relation fields have the wrong shape', shape)

  const values = checkFieldValues(fields, body, registry)
  if (values.length > 0) return refuse('Some values are not valid', values)

  const required = checkRequiredInParagraphItems(fields, body, registry)
  if (required.length > 0) return refuse('Required fields are missing', required)

  if (db) {
    const missing = await findMissingReferences(db, fields, body, registry)
    if (missing.length > 0) return refuse('Relation fields refer to items that do not exist', missing)
  }
  return null
}

// Extract IDs from already-resolved media field values ({ id: string } objects).
// Admin repos are created without relation resolution (see app.ts) so edit forms get
// plain foreign-key id strings back — media fields here are raw ids, not resolved
// { id, url, ... } objects.
// ─── List query helpers (shared between content and taxonomy list routes) ─────

type ListQueryResult =
  | {
      ok: true
      pagination: { page: number; per_page: number }
      sortBy: string
      sortOrder: string
      filters: Record<string, FilterValue>
      search: string
    }
  | { ok: false; response: { code: string; message: string }; status: 400 }

// `columnFor` maps a validated label to its storage column. Filters are
// validated against labels (what the client sends) and emitted as columns (what
// the repository queries) — without it a renamed field would be filtered on a
// column that does not exist.
function parseListQuery(
  url: string,
  schemaFieldNames: Set<string>,
  itemPath: string,
  columnFor: (label: string) => string | undefined
): ListQueryResult {
  const searchParams = new URL(url).searchParams

  const pagination = parsePagination(
    searchParams.get('page') ?? undefined,
    searchParams.get('per_page') ?? undefined
  )
  if (!pagination.ok) {
    return {
      ok: false,
      response: {
        code: 'INVALID_PAGINATION',
        message: 'page must be ≥ 1 and per_page must be between 1 and 100',
      },
      status: 400,
    }
  }

  const sortBy = searchParams.get('sort_by') ?? 'created_at'
  if (!SORTABLE_FIELDS.has(sortBy)) {
    return {
      ok: false,
      response: {
        code: 'INVALID_SORT_FIELD',
        message: `'${sortBy}' is not sortable. Allowed: title, created_at, updated_at`,
      },
      status: 400,
    }
  }

  const sortOrder = searchParams.get('sort_order') ?? 'asc'
  if (sortOrder !== 'asc' && sortOrder !== 'desc') {
    return {
      ok: false,
      response: { code: 'INVALID_SORT_FIELD', message: `sort_order must be 'asc' or 'desc'` },
      status: 400,
    }
  }

  const filtersResult = parseFilters(url, schemaFieldNames, columnFor)
  if (!filtersResult.ok) {
    return {
      ok: false,
      response: {
        code: 'INVALID_FILTER_FIELD',
        message: `Filter field '${filtersResult.invalidField}' does not exist on this schema`,
      },
      status: 400,
    }
  }

  // A list returns each item's stored row: paragraph and many-to-many fields
  // live in other tables and only the item read loads them (#103). The admin
  // repositories keep relations as raw ids for the edit forms, so include
  // can't expand anything here (#102).
  if (searchParams.getAll('include').some((value) => parseInclude(value).length > 0)) {
    return {
      ok: false,
      response: {
        code: 'INVALID_INCLUDE_FIELD',
        message: `Admin lists return stored rows and don't expand relations. Get the item from ${itemPath.replace(':id', '{id}')} for its paragraphs and references.`,
      },
      status: 400,
    }
  }

  const search = (searchParams.get('search') ?? '').trim()

  return {
    ok: true,
    pagination,
    sortBy,
    sortOrder,
    filters: filtersResult.filters,
    search,
  }
}

// ─── Register ─────────────────────────────────────────────────────────────────

export function registerAdminContentRoutes(
  app: Hono,
  registry: SchemaRegistry,
  repos: ContentRepos,
  projectors: Projectors,
  mediaRepo: MediaRepository,
  requirePermission: ReturnType<typeof createPermissionMiddleware>,
  db?: DrizzlePostgresInstance,
): void {
  const paths = createAdminPaths()

  // ── Content type routes ───────────────────────────────────────────────────

  for (const [typeName, contentType] of Object.entries(registry.content_types)) {
    const repo = repos[typeName]
    if (!repo) continue

    const schemaFieldNames = new Set<string>([
      ...contentType.fields.map((f) => f.name),
      ...contentType.system_fields.map((f) => f.name),
    ])

    const itemPath = paths.contentItem(typeName)

    const projector = projectors[typeName]!
    const fieldKeys = projector.map

    const requiredFields = contentType.fields.filter((f) => f.required)

    const mediaFields = contentType.fields.filter(
      (f) => f.field_type === 'image' || f.field_type === 'video' || f.field_type === 'file'
    )

    // Free-text search target — text/plain fields (mirrors the "first text field is
    // the title" convention the admin frontend already uses) plus slug, when present.
    // Singleton (only_one) content types have no slug column at all.
    const searchableColumns = [
      ...contentType.fields
        .filter((f) => f.field_type === 'text/plain' && f.db_column !== null)
        .map((f) => f.db_column!.column_name),
      ...(contentType.system_fields.some((f) => f.name === 'slug') ? ['slug'] : []),
    ]

    // GET /admin/api/{base_path}
    app.get(
      paths.contentCollection(typeName),
      requirePermission('content:read'),
      async (c) => {
        const parsed = parseListQuery(c.req.url, schemaFieldNames, itemPath, fieldKeys.columnFor)
        if (!parsed.ok) {
          return c.json({ ok: false, error: parsed.response }, parsed.status)
        }

        const publishedParam = c.req.query('published')
        const extraFilters: Record<string, FilterValue> = {}
        if (publishedParam === 'false') extraFilters['published'] = false

        // parsed.sortBy is a validated label; map it to its storage column
        // before it reaches the repository. The cast is a narrow lie — core
        // types sort_by as the label union, but the repository immediately
        // re-validates the mapped value against sortableColumns.
        const sortColumn = fieldKeys.columnFor(parsed.sortBy) ?? parsed.sortBy

        const findOpts: Parameters<typeof repo.findMany>[0] = {
          page: parsed.pagination.page,
          per_page: parsed.pagination.per_page,
          sort_by: sortColumn as 'title' | 'created_at' | 'updated_at',
          sort_order: parsed.sortOrder as 'asc' | 'desc',
          filters: { ...parsed.filters, ...extraFilters },
        }
        if (publishedParam === 'true') findOpts.published_only = true
        if (parsed.search !== '' && searchableColumns.length > 0) {
          findOpts.search = { term: parsed.search, columns: searchableColumns }
        }

        const result = await repo.findMany(findOpts)

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        const data = result.data.map((row) =>
          projectRow(row as Record<string, unknown>, typeName, projectors)
        )

        return c.json({ ...result, data })
      }
    )

    // GET /admin/api/{base_path}/:id
    app.get(
      paths.contentItem(typeName),
      requirePermission('content:read'),
      requireUuidParam('Not found'),
      async (c) => {
        const id = c.req.param('id')!
        const item = await repo.findOne(id)

        if (!item) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } },
            404
          )
        }

        if (db) await loadRelationsForEdit(db, registry, contentType.fields, id, item as Record<string, unknown>)

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        // Mapped after the paragraph/junction population above so those
        // label-keyed additions survive.
        const data = projectRow(item as Record<string, unknown>, typeName, projectors)

        return c.json({ ok: true, data })
      }
    )

    // POST /admin/api/{base_path}
    app.post(
      paths.contentCollection(typeName),
      requirePermission('content:create'),
      async (c) => {
        const raw = await readJsonObject(c)
        if (!raw) return bodyNotAnObject(c)
        const body = emptyValuesToNull(contentType.fields, raw, registry)

        if (contentType.only_one) {
          const existing = await repo.findMany({ page: 1, per_page: 1 })
          if (existing.meta.total > 0) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'SINGLETON_ALREADY_EXISTS',
                  message: `Only one instance of '${contentType.label}' is allowed`,
                },
              },
              409
            )
          }
        } else {
          const slug = body['slug']
          if (typeof slug !== 'string' || slug.trim() === '') {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'VALIDATION_ERROR',
                  message: 'Required fields are missing',
                  details: [{ field: 'slug', message: 'Slug is required' }],
                },
              },
              422
            )
          }

          if (!SLUG_PATTERN.test(slug)) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'INVALID_SLUG_FORMAT',
                  message:
                    'Slug must be lowercase alphanumeric with hyphens only — no leading or trailing hyphens',
                },
              },
              422
            )
          }

          const conflict = await repo.findBySlug(slug)
          if (conflict) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'SLUG_CONFLICT',
                  message: `Slug '${slug}' already exists for this content type`,
                },
              },
              409
            )
          }
        }

        return writeNewItem(c, body)
      }
    )

    // Shared write paths. POST, PATCH and the singleton PUT all funnel through
    // these two functions so the verbs cannot drift apart — the verb-specific
    // pre-checks (slug rules, singleton existence, 404s) stay in the routes.

    const writeNewItem = async (c: Context, body: Record<string, unknown>) => {
        const inputError = await relationInputError(c, contentType.fields, body, registry, db)
        if (inputError) return inputError
        // Inbound boundary: the request body arrives label-keyed; everything
        // downstream (insert data, media delta) works in storage keys.
        const storageBody = fieldKeys.toStorage(body)

        const fieldErrors = checkRequiredFields(requiredFields, body)
        if (fieldErrors.length > 0) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Required fields are missing',
                details: fieldErrors,
              },
            },
            422
          )
        }

        if (body['published'] === true) {
          const publishDeny = await requirePermission('content:edit')(c, async () => {})
          if (publishDeny) return publishDeny
        }

        // Storage-keyed payload. `storageBody` was normalized at the inbound
        // boundary, so each value is found under its column name.
        const columnBackedFields = contentType.fields.filter(isColumnBacked)
        const columnData: Record<string, unknown> = {
          published: body['published'] ?? false,
        }
        if (contentType.only_one) {
          columnData['slug'] = typeName
        } else {
          columnData['slug'] = body['slug']
        }
        for (const f of columnBackedFields) {
          const key = f.db_column.column_name
          if (!Object.hasOwn(storageBody, key)) continue
          columnData[key] = storageBody[key]
        }

        // Resolve base_path_id (seeded from routes.json at startup)
        if (db) {
          const basePathId = await lookupBasePathId(db, contentType.default_base_path)
          if (!basePathId) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'BASE_PATH_NOT_FOUND',
                  message: `Base path '${contentType.default_base_path}' not found — run manguito migrate`,
                },
              },
              500
            )
          }
          columnData['base_path_id'] = basePathId
        }

        const item = await repo.create(columnData as Parameters<typeof repo.create>[0])
        const itemId = (item as Record<string, unknown>)['id'] as string

        await persistRelationFields(
          db, registry, mediaRepo, contentType.fields, body, itemId, contentType.db.table_name,
          topLevelMediaDelta(mediaFields, null, storageBody)
        )

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        const data = projectRow(item as Record<string, unknown>, typeName, projectors)

        return c.json({ ok: true, data }, 201)
    }

    // PATCH /admin/api/{base_path}/:id
    app.patch(
      paths.contentItem(typeName),
      requirePermission('content:edit'),
      requireUuidParam('Not found'),
      async (c) => {
        const id = c.req.param('id')!
        const raw = await readJsonObject(c)
        if (!raw) return bodyNotAnObject(c)
        const body = emptyValuesToNull(contentType.fields, raw, registry)

        const existing = await repo.findOne(id)
        if (!existing) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } },
            404
          )
        }

        if (!contentType.only_one && Object.hasOwn(body, 'slug')) {
          const slug = body['slug']
          if (typeof slug !== 'string' || slug.trim() === '') {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'VALIDATION_ERROR',
                  message: 'Required fields are missing',
                  details: [{ field: 'slug', message: 'Slug cannot be empty' }],
                },
              },
              422
            )
          }

          if (!SLUG_PATTERN.test(slug)) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'INVALID_SLUG_FORMAT',
                  message:
                    'Slug must be lowercase alphanumeric with hyphens only — no leading or trailing hyphens',
                },
              },
              422
            )
          }

          const conflict = await repo.findBySlug(slug)
          if (conflict && (conflict as Record<string, unknown>)['id'] !== id) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'SLUG_CONFLICT',
                  message: `Slug '${slug}' already exists for this content type`,
                },
              },
              409
            )
          }
        }

        return writeExistingItem(c, id, existing as Record<string, unknown>, body)
      }
    )

    const writeExistingItem = async (
      c: Context,
      id: string,
      existing: Record<string, unknown>,
      body: Record<string, unknown>,
    ) => {
        const inputError = await relationInputError(c, contentType.fields, body, registry, db)
        if (inputError) return inputError
        // Inbound boundary: the request body arrives label-keyed; everything
        // downstream (insert data, media delta) works in storage keys.
        const storageBody = fieldKeys.toStorage(body)

        if (body['published'] === true) {
          const publishDeny = await requirePermission('content:edit')(c, async () => {})
          if (publishDeny) return publishDeny

          // `existing` is a raw SELECT * row (storage-keyed) but
          // checkRequiredFields reads labels, as does `body` — project the row
          // to labels first so a renamed field's stored value is actually seen.
          const merged = await valuesForPublishCheck(db, registry, requiredFields, id, fieldKeys.toLabels(existing as Record<string, unknown>), body)
          const fieldErrors = checkRequiredFields(requiredFields, merged)
          if (fieldErrors.length > 0) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'PUBLISH_VALIDATION_ERROR',
                  message: 'Cannot publish — required fields are missing',
                  details: fieldErrors,
                },
              },
              422
            )
          }
        }

        // Storage-keyed payload. `storageBody` was normalized at the inbound
        // boundary, so each value is found under its column name.
        const patchColumnBackedFields = contentType.fields.filter(isColumnBacked)
        const patchData: Record<string, unknown> = {}
        if (!contentType.only_one && Object.hasOwn(body, 'slug')) patchData['slug'] = body['slug']
        if (Object.hasOwn(body, 'published')) patchData['published'] = body['published']
        for (const f of patchColumnBackedFields) {
          const key = f.db_column.column_name
          if (!Object.hasOwn(storageBody, key)) continue
          patchData[key] = storageBody[key]
        }

        const updated = await repo.update(id, patchData as Parameters<typeof repo.update>[1])
        if (!updated) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } },
            404
          )
        }

        await persistRelationFields(
          db, registry, mediaRepo, contentType.fields, body, id, contentType.db.table_name,
          topLevelMediaDelta(mediaFields, existing as Record<string, unknown>, storageBody)
        )

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        const data = projectRow(updated as Record<string, unknown>, typeName, projectors)

        return c.json({ ok: true, data })
    }

    // PUT /admin/api/{base_path} — singleton upsert.
    //
    // A singleton has no id in its admin route, so it cannot be addressed by the
    // `/:id` PATCH. The parser declares `http_methods: ['GET','PUT','PATCH']` for
    // `only_one` types and the admin form posts here, so this is the verb that
    // completes that contract: create the row on first save, update it after.
    // Registered only for singletons — collections keep POST/PATCH.
    if (contentType.only_one) {
      app.put(
        paths.contentCollection(typeName),
        requirePermission('content:edit'),
        async (c) => {
          const raw = await readJsonObject(c)
          if (!raw) return bodyNotAnObject(c)
          const body = emptyValuesToNull(contentType.fields, raw, registry)

          const existingResult = await repo.findMany({ page: 1, per_page: 1 })
          const existing = existingResult.data[0] as Record<string, unknown> | undefined

          if (!existing) {
            // First save materialises the row, which is a create — gate it on
            // content:create in addition to the route's content:edit.
            const createDeny = await requirePermission('content:create')(c, async () => {})
            if (createDeny) return createDeny
            return writeNewItem(c, body)
          }

          return writeExistingItem(c, existing['id'] as string, existing, body)
        }
      )
    }

    // DELETE /admin/api/{base_path}/:id
    app.delete(
      paths.contentItem(typeName),
      requirePermission('content:delete'),
      requireUuidParam('Not found'),
      async (c) => {
        const id = c.req.param('id')!
        const item = await repo.findOne(id)

        if (!item) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } },
            404
          )
        }

        const outcome = await deleteItemCascade(db, registry, mediaRepo, {
          typeName,
          fields: contentType.fields,
          mediaFields,
          repo,
          id,
          row: item as Record<string, unknown>,
        })
        if (!outcome.ok) {
          return c.json({ ok: false, error: { code: 'ITEM_IN_USE', message: outcome.message } }, 409)
        }

        return c.json({ ok: true })
      }
    )
  }

  // ── Taxonomy type routes ──────────────────────────────────────────────────

  for (const [typeName, taxonomyType] of Object.entries(registry.taxonomy_types)) {
    const repo = repos[typeName]
    if (!repo) continue

    const schemaFieldNames = new Set<string>([
      ...taxonomyType.fields.map((f) => f.name),
      ...taxonomyType.system_fields.map((f) => f.name),
    ])

    const itemPath = paths.taxonomyItem(typeName)

    const projector = projectors[typeName]!
    const fieldKeys = projector.map

    const requiredFields = taxonomyType.fields.filter((f) => f.required)

    const mediaFields = taxonomyType.fields.filter(
      (f) => f.field_type === 'image' || f.field_type === 'video' || f.field_type === 'file'
    )

    const searchableColumns = [
      ...taxonomyType.fields
        .filter((f) => f.field_type === 'text/plain' && f.db_column !== null)
        .map((f) => f.db_column!.column_name),
      ...(taxonomyType.system_fields.some((f) => f.name === 'slug') ? ['slug'] : []),
    ]

    // GET /admin/api/taxonomy/{type}
    app.get(
      paths.taxonomyCollection(typeName),
      requirePermission('content:read'),
      async (c) => {
        const parsed = parseListQuery(c.req.url, schemaFieldNames, itemPath, fieldKeys.columnFor)
        if (!parsed.ok) {
          return c.json({ ok: false, error: parsed.response }, parsed.status)
        }

        const publishedParam = c.req.query('published')
        const extraFilters: Record<string, FilterValue> = {}
        if (publishedParam === 'false') extraFilters['published'] = false

        // parsed.sortBy is a validated label; map it to its storage column
        // before it reaches the repository. The cast is a narrow lie — core
        // types sort_by as the label union, but the repository immediately
        // re-validates the mapped value against sortableColumns.
        const sortColumn = fieldKeys.columnFor(parsed.sortBy) ?? parsed.sortBy

        const findOpts: Parameters<typeof repo.findMany>[0] = {
          page: parsed.pagination.page,
          per_page: parsed.pagination.per_page,
          sort_by: sortColumn as 'title' | 'created_at' | 'updated_at',
          sort_order: parsed.sortOrder as 'asc' | 'desc',
          filters: { ...parsed.filters, ...extraFilters },
        }
        if (publishedParam === 'true') findOpts.published_only = true
        if (parsed.search !== '' && searchableColumns.length > 0) {
          findOpts.search = { term: parsed.search, columns: searchableColumns }
        }

        const result = await repo.findMany(findOpts)

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        const data = result.data.map((row) =>
          projectRow(row as Record<string, unknown>, typeName, projectors)
        )

        return c.json({ ...result, data })
      }
    )

    // GET /admin/api/taxonomy/{type}/:id
    app.get(
      paths.taxonomyItem(typeName),
      requirePermission('content:read'),
      requireUuidParam('Taxonomy term not found'),
      async (c) => {
        const id = c.req.param('id')!
        const item = await repo.findOne(id)

        if (!item) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Taxonomy term not found' } },
            404
          )
        }

        if (db) await loadRelationsForEdit(db, registry, taxonomyType.fields, id, item as Record<string, unknown>)

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        // Mapped after the relation population above, so those additions survive.
        const data = projectRow(item as Record<string, unknown>, typeName, projectors)

        return c.json({ ok: true, data })
      }
    )

    // POST /admin/api/taxonomy/{type}
    app.post(
      paths.taxonomyCollection(typeName),
      requirePermission('content:create'),
      async (c) => {
        const raw = await readJsonObject(c)
        if (!raw) return bodyNotAnObject(c)
        const body = emptyValuesToNull(taxonomyType.fields, raw, registry)
        const inputError = await relationInputError(c, taxonomyType.fields, body, registry, db)
        if (inputError) return inputError

        // Inbound boundary: the request body arrives label-keyed; everything
        // downstream (insert data, media delta) works in storage keys.
        const storageBody = fieldKeys.toStorage(body)

        const fieldErrors = checkRequiredFields(requiredFields, body)
        if (fieldErrors.length > 0) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Required fields are missing',
                details: fieldErrors,
              },
            },
            422
          )
        }

        if (body['published'] === true) {
          const publishDeny = await requirePermission('content:edit')(c, async () => {})
          if (publishDeny) return publishDeny
        }

        // Storage-keyed payload. `storageBody` was normalized at the inbound
        // boundary, so each value is found under its column name.
        const taxColumnBackedFields = taxonomyType.fields.filter(isColumnBacked)
        const taxColumnData: Record<string, unknown> = {
          published: body['published'] ?? false,
        }
        for (const f of taxColumnBackedFields) {
          const key = f.db_column.column_name
          if (!Object.hasOwn(storageBody, key)) continue
          taxColumnData[key] = storageBody[key]
        }

        const item = await repo.create(taxColumnData as Parameters<typeof repo.create>[0])
        const taxItemId = (item as Record<string, unknown>)['id'] as string

        await persistRelationFields(
          db, registry, mediaRepo, taxonomyType.fields, body, taxItemId, taxonomyType.db.table_name,
          topLevelMediaDelta(mediaFields, null, storageBody)
        )

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        const data = projectRow(item as Record<string, unknown>, typeName, projectors)

        return c.json({ ok: true, data }, 201)
      }
    )

    // PATCH /admin/api/taxonomy/{type}/:id
    app.patch(
      paths.taxonomyItem(typeName),
      requirePermission('content:edit'),
      requireUuidParam('Taxonomy term not found'),
      async (c) => {
        const id = c.req.param('id')!
        const raw = await readJsonObject(c)
        if (!raw) return bodyNotAnObject(c)
        const body = emptyValuesToNull(taxonomyType.fields, raw, registry)

        // Inbound boundary: the request body arrives label-keyed; everything
        // downstream (insert data, media delta) works in storage keys.
        const storageBody = fieldKeys.toStorage(body)

        const existing = await repo.findOne(id)
        if (!existing) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Taxonomy term not found' } },
            404
          )
        }
        const inputError = await relationInputError(c, taxonomyType.fields, body, registry, db)
        if (inputError) return inputError

        if (body['published'] === true) {
          const publishDeny = await requirePermission('content:edit')(c, async () => {})
          if (publishDeny) return publishDeny

          // `existing` is a raw SELECT * row (storage-keyed) but
          // checkRequiredFields reads labels, as does `body` — project the row
          // to labels first so a renamed field's stored value is actually seen.
          const merged = await valuesForPublishCheck(db, registry, requiredFields, id, fieldKeys.toLabels(existing as Record<string, unknown>), body)
          const fieldErrors = checkRequiredFields(requiredFields, merged)
          if (fieldErrors.length > 0) {
            return c.json(
              {
                ok: false,
                error: {
                  code: 'PUBLISH_VALIDATION_ERROR',
                  message: 'Cannot publish — required fields are missing',
                  details: fieldErrors,
                },
              },
              422
            )
          }
        }

        // Storage-keyed payload. `storageBody` was normalized at the inbound
        // boundary, so each value is found under its column name.
        const taxPatchColumnBackedFields = taxonomyType.fields.filter(isColumnBacked)
        const taxPatchData: Record<string, unknown> = {}
        if (Object.hasOwn(body, 'published')) taxPatchData['published'] = body['published']
        for (const f of taxPatchColumnBackedFields) {
          const key = f.db_column.column_name
          if (!Object.hasOwn(storageBody, key)) continue
          taxPatchData[key] = storageBody[key]
        }

        const updated = await repo.update(id, taxPatchData as Parameters<typeof repo.update>[1])
        if (!updated) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Taxonomy term not found' } },
            404
          )
        }

        await persistRelationFields(
          db, registry, mediaRepo, taxonomyType.fields, body, id, taxonomyType.db.table_name,
          topLevelMediaDelta(mediaFields, existing as Record<string, unknown>, storageBody)
        )

        // Outbound boundary: rows are storage-keyed; responses speak labels.
        const data = projectRow(updated as Record<string, unknown>, typeName, projectors)

        return c.json({ ok: true, data })
      }
    )

    // DELETE /admin/api/taxonomy/{type}/:id
    app.delete(
      paths.taxonomyItem(typeName),
      requirePermission('content:delete'),
      requireUuidParam('Taxonomy term not found'),
      async (c) => {
        const id = c.req.param('id')!
        const item = await repo.findOne(id)

        if (!item) {
          return c.json(
            { ok: false, error: { code: 'NOT_FOUND', message: 'Taxonomy term not found' } },
            404
          )
        }

        const outcome = await deleteItemCascade(db, registry, mediaRepo, {
          typeName,
          fields: taxonomyType.fields,
          mediaFields,
          repo,
          id,
          row: item as Record<string, unknown>,
        })
        if (!outcome.ok) {
          return c.json({ ok: false, error: { code: 'ITEM_IN_USE', message: outcome.message } }, 409)
        }

        return c.json({ ok: true })
      }
    )
  }

  // ── Config endpoint ───────────────────────────────────────────────────────

  app.get('/admin/api/config', (c) => {
    return c.json({
      ok: true,
      data: {
        content_types: Object.values(registry.content_types).map((ct) => ({
          name: ct.name,
          label: ct.label,
          only_one: ct.only_one,
          default_base_path: ct.default_base_path,
          fields: ct.fields,
          system_fields: ct.system_fields,
        })),
        taxonomy_types: Object.values(registry.taxonomy_types).map((tt) => ({
          name: tt.name,
          label: tt.label,
          fields: tt.fields,
          system_fields: tt.system_fields,
        })),
        enum_types: Object.values(registry.enum_types).map((et) => ({
          name: et.name,
          label: et.label,
          values: et.values,
        })),
      },
    })
  })
}
