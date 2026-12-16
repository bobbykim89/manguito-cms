import { GraphQLError } from 'graphql'
import type { ParsedField } from '@bobbykim/manguito-cms-core'
import type { GraphQLContext } from './context.js'
import { translateFilters } from './filters.js'
import { isColumnBacked, type FieldKeyMap } from '../field-keys.js'
import { isUuid } from '../uuid.js'
import { filterValueMessage, type ColumnTypeOf } from '../filter-values.js'
import { graphqlTypeName, toCamelCase } from './naming.js'

type Row = Record<string, unknown>

function codeError(code: string, message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code } })
}

function isPublished(item: Row | null): boolean {
  return !!item && item['published'] === true
}

/**
 * A GraphQL field's value on a content row. The GraphQL field NAME comes from
 * the field's label (see naming.ts), but the value lives under its storage
 * column, which differs once a field has been renamed.
 *
 * `fallback` is the value a version declares for a column that stopped being
 * written: rows created since the removal hold null there. Substituted on
 * null/undefined ONLY — never on '' or 0 — matching projectRow's rule, so the
 * REST and GraphQL surfaces cannot disagree about the same version.
 */
export function resolveFieldValue(
  field: ParsedField,
  row: Record<string, unknown>,
  fallback?: unknown
): unknown {
  const key = isColumnBacked(field) ? field.db_column.column_name : field.name
  const value = row[key]
  if ((value === null || value === undefined) && fallback !== undefined) return fallback
  return value ?? null
}

export function scalarFieldResolver(field: ParsedField, fallback?: unknown) {
  return (parent: Row): unknown => resolveFieldValue(field, parent, fallback)
}

export function relationFieldResolver(typeName: string, schemaFieldName: string) {
  return (parent: Row, _args: unknown, ctx: GraphQLContext): Promise<unknown> =>
    ctx.loaders.load(typeName, schemaFieldName, parent)
}

export function programmaticFieldResolver(
  typeName: string,
  schemaFieldName: string,
  mediaFieldNames: readonly string[] = [],
  fieldKeys?: FieldKeyMap
) {
  const field = `${graphqlTypeName(typeName)}.${toCamelCase(schemaFieldName)}`
  return async (parent: Row, _args: unknown, ctx: GraphQLContext): Promise<unknown> => {
    const state = ctx.programmatic
    const def = ctx.resolver.definition(typeName, schemaFieldName)
    // No resolver can be bound here (a paragraph type's field): null, and no
    // warning, since on_list could not enable it.
    if (def === undefined) return null
    // Only the root row of a single-item query resolves a field without
    // on_list. A collection row, or any row reached through a relation, costs
    // one resolver call per row, so it resolves to null and warns once.
    if (!state.singleRoots.has(parent) && def.on_list !== true) {
      state.warn({
        code: 'PROGRAMMATIC_NOT_ON_LIST',
        message: `${field} is not resolved in lists. Set on_list: true in its programmaticField to enable it.`,
        field,
      })
      return null
    }
    let record = state.records.get(parent)
    if (!record) {
      record = buildProgrammaticRecord(typeName, parent, ctx, mediaFieldNames, fieldKeys)
      state.records.set(parent, record)
    }
    // Resolves only this field: an unselected sibling never runs.
    return state.load(typeName, schemaFieldName, await record)
  }
}

// A programmatic resolver reads its record through `ctx.get()`, so that record
// must look the same on both public surfaces. REST resolves media fields to full
// objects before running resolvers; GraphQL reads through repositories that
// resolve nothing, so without this `ctx.get('hero').url` would work over REST and
// silently fall back to null over GraphQL.
//
// Media is resolved into a COPY, never the row itself: the programmatic record is
// built from a copy so that projecting it to current's labels (toLabels below)
// never touches the parent row, which the field resolvers still read by column.
// The dataloaders resolve relations in place and idempotently now, so handing the
// parent itself back to the loader would no longer break anything either — the
// copy is kept to keep this path from mutating the parent, and it is harmless:
// loaders still batch across the copy, so this costs no extra query.
//
// `ctx.get(fieldName)` takes the schema field name (the LABEL), so the record is
// projected to CURRENT's labels (the caller passes current's map on every
// version) before the resolver runs — the same order REST uses (see "Response
// projection order" in routes/content.ts). GraphQL has no route-level
// projection to double up with: every other field resolves per field by column
// (resolveFieldValue), so this copy is the only mapped row, and it is mapped
// strictly after the media loaders have run.
//
// The record built from a single-root parent joins `singleRoots` too, so the
// field loader resolves it in 'item' mode (programmatic-loaders.ts).
async function buildProgrammaticRecord(
  typeName: string,
  parent: Row,
  ctx: GraphQLContext,
  mediaFieldNames: readonly string[],
  fieldKeys?: FieldKeyMap
): Promise<Record<string, unknown>> {
  const toLabels = (row: Row): Row => (fieldKeys ? fieldKeys.toLabels(row) : row)

  const enriched: Row = { ...parent }
  if (mediaFieldNames.length > 0) {
    await Promise.all(mediaFieldNames.map((name) => ctx.loaders.load(typeName, name, enriched)))
  }
  // The loaders resolve each media object IN PLACE under its storage column,
  // so toLabels carries it to its label like any scalar.
  const record = toLabels(enriched)
  if (ctx.programmatic.singleRoots.has(parent)) ctx.programmatic.singleRoots.add(record)
  return record
}

type CollectionArgs = {
  page?: number
  perPage?: number
  /**
   * The sort enum's internal value (filters.ts `SORTABLE`), which mixes two key
   * spaces: `created_at` / `updated_at` are system COLUMNS, but `title` is a
   * schema field's LABEL. It must be mapped before it reaches the repository.
   */
  sortBy?: string
  sortOrder?: 'asc' | 'desc'
  filter?: Record<string, unknown>
}

export function collectionResolver(
  typeName: string,
  nameMap: { toSchema(g: string): string },
  fieldKeys?: FieldKeyMap,
  columnTypeOf?: ColumnTypeOf
) {
  return async (_root: unknown, args: CollectionArgs, ctx: GraphQLContext) => {
    const page = args.page ?? 1
    const perPage = args.perPage ?? 10
    if (!Number.isInteger(page) || page < 1) {
      throw codeError('INVALID_PAGINATION', 'page must be ≥ 1')
    }
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100) {
      throw codeError('INVALID_PAGINATION', 'perPage must be between 1 and 100')
    }
    const filters = translateFilters(args.filter, nameMap, fieldKeys?.columnFor, columnTypeOf)
    if (!filters.ok) {
      throw codeError('INVALID_FILTER_VALUE', filterValueMessage(filters.error.field, filters.error.columnType))
    }
    const repo = ctx.repos[typeName]!
    // `ORDER BY` takes a storage column, never a label. `columnFor` resolves a
    // schema field's label to its column; a system column (`created_at`,
    // `updated_at`) is not a label at all, so it has no entry and falls
    // through unchanged. Identity today, since every label equals its column.
    const sortBy = args.sortBy ?? 'created_at'
    const sortColumn = fieldKeys?.columnFor(sortBy) ?? sortBy
    const result = await repo.findMany({
      published_only: true,
      page,
      per_page: perPage,
      sort_by: sortColumn as 'title' | 'created_at' | 'updated_at',
      sort_order: args.sortOrder ?? 'asc',
      filters: filters.value,
    })
    return { data: result.data as Row[], meta: result.meta }
  }
}

// The row a single-item root query returns is the one place a programmatic
// field without on_list resolves (see programmaticFieldResolver).
function markSingleRoot(ctx: GraphQLContext, row: Row | null): Row | null {
  if (row) ctx.programmatic.singleRoots.add(row)
  return row
}

export function singleBySlugResolver(typeName: string) {
  return async (_root: unknown, args: { slug: string }, ctx: GraphQLContext): Promise<Row | null> => {
    const repo = ctx.repos[typeName]!
    const item = (await repo.findBySlug(args.slug)) as Row | null
    return markSingleRoot(ctx, isPublished(item) ? item : null)
  }
}

export function singletonResolver(typeName: string) {
  return async (_root: unknown, _args: unknown, ctx: GraphQLContext): Promise<Row | null> => {
    const repo = ctx.repos[typeName]!
    const result = await repo.findMany({ published_only: true, page: 1, per_page: 1 })
    return markSingleRoot(ctx, (result.data[0] as Row | undefined) ?? null)
  }
}

export function taxonomySingleResolver(typeName: string) {
  return async (_root: unknown, args: { id: string }, ctx: GraphQLContext): Promise<Row | null> => {
    // A malformed id names no row; sent on, it would fail Postgres's uuid cast.
    if (!isUuid(args.id)) return null
    const repo = ctx.repos[typeName]!
    const item = (await repo.findOne(args.id)) as Row | null
    return markSingleRoot(ctx, isPublished(item) ? item : null)
  }
}
