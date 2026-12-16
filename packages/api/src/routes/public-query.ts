import type { FilterValue, ParsedContentType, ParsedTaxonomyType } from '@bobbykim/manguito-cms-core'
import { isColumnBacked, type FieldKeyMap } from '../field-keys.js'
import { createColumnTypeLookup, filterValueMessage } from '../filter-values.js'
import {
  SORTABLE_FIELDS,
  RELATION_FIELD_TYPES,
  parsePagination,
  parseInclude,
  parseFilters,
} from './query-params.js'

// The query options a public content or taxonomy route accepts, checked in
// the served version's own vocabulary before anything reaches the repository.
// An invalid option is an expected client error, so it is returned, not
// thrown (ADR 0001); the route answers it with a 400 envelope.

export type QueryError = {
  code:
    | 'INVALID_PAGINATION'
    | 'INVALID_SORT_FIELD'
    | 'INVALID_FILTER_FIELD'
    | 'INVALID_FILTER_VALUE'
    | 'INVALID_INCLUDE_FIELD'
  message: string
}

export type ListQuery = {
  page: number
  per_page: number
  /** The storage column, already mapped from this version's label. */
  sort_by: string
  sort_order: 'asc' | 'desc'
  filters: Record<string, FilterValue>
  /** Registry names, as the repository's relation map is keyed. */
  include: string[]
}

export type PublicQueryParser = {
  list(url: string): { ok: true; value: ListQuery } | { ok: false; error: QueryError }
  include(url: string): { ok: true; value: string[] } | { ok: false; error: QueryError }
}

export function createPublicQueryParser(
  type: ParsedContentType | ParsedTaxonomyType,
  fieldKeys: FieldKeyMap
): PublicQueryParser {
  const kind = type.schema_type === 'taxonomy-type' ? 'taxonomy type' : 'content type'

  // Relation fields a consumer may `?include=`, keyed by the name THIS
  // version speaks and mapped to the registry name the repository speaks.
  // They differ for a column-backed relation this version renames. The
  // repository's relation map stays keyed by registry name, because it also
  // has to cover paragraph and many-to-many fields, which have no column.
  const includeNames = new Map<string, string>()
  for (const f of type.fields) {
    if (!RELATION_FIELD_TYPES.has(f.field_type)) continue
    if (isColumnBacked(f)) {
      const label = fieldKeys.labelFor(f.db_column.column_name)
      if (label !== undefined) includeNames.set(label, f.name)
    } else {
      includeNames.set(f.name, f.name)
    }
  }

  // This version's own filter/sort surface: the labels THIS version
  // exposes (`fieldKeys.labels` — column-backed fields only, so
  // programmatic/paragraph/many-to-many fields are already excluded) plus
  // system fields, which are identical on every version. Sourcing this from
  // `type.fields` (always CURRENT) instead would reject a pinned version's
  // own label and accept current's — a name this version's map cannot
  // resolve, which would otherwise reach SQL unresolved.
  const filterableFieldNames = new Set<string>([
    ...fieldKeys.labels,
    ...type.system_fields.map((f) => f.name),
  ])
  // SORTABLE_FIELDS is the same across every version; only the subset THIS
  // version can actually resolve (its own labels, plus system fields) is
  // safe to accept from a request. A label absent from this version's map
  // must be rejected here, not discovered as a 500 once it reaches SQL.
  const sortableFieldNames = new Set(
    [...SORTABLE_FIELDS].filter((f) => filterableFieldNames.has(f))
  )

  // Filter values are typed by storage column, from the current definition.
  const columnTypeOf = createColumnTypeLookup(type)

  function include(url: string): { ok: true; value: string[] } | { ok: false; error: QueryError } {
    const out: string[] = []
    for (const field of parseInclude(new URL(url).searchParams.get('include') ?? undefined)) {
      const registryName = includeNames.get(field)
      if (registryName === undefined) {
        return { ok: false, error: { code: 'INVALID_INCLUDE_FIELD', message: `'${field}' is not a valid relation field` } }
      }
      out.push(registryName)
    }
    return { ok: true, value: out }
  }

  function list(url: string): { ok: true; value: ListQuery } | { ok: false; error: QueryError } {
    const params = new URL(url).searchParams
    const query = (name: string) => params.get(name) ?? undefined

    const pagination = parsePagination(query('page'), query('per_page'))
    if (!pagination.ok) {
      return {
        ok: false,
        error: { code: 'INVALID_PAGINATION', message: 'page must be ≥ 1 and per_page must be between 1 and 100' },
      }
    }

    const sortBy = query('sort_by') ?? 'created_at'
    if (!sortableFieldNames.has(sortBy)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_SORT_FIELD',
          message: `'${sortBy}' is not sortable. Allowed: ${[...sortableFieldNames].join(', ')}`,
        },
      }
    }

    const sortOrder = query('sort_order') ?? 'asc'
    if (sortOrder !== 'asc' && sortOrder !== 'desc') {
      return { ok: false, error: { code: 'INVALID_SORT_FIELD', message: `sort_order must be 'asc' or 'desc'` } }
    }

    const filtersResult = parseFilters(url, filterableFieldNames, fieldKeys.columnFor, columnTypeOf)
    if (!filtersResult.ok && 'invalidValue' in filtersResult) {
      const { field, columnType } = filtersResult.invalidValue
      return { ok: false, error: { code: 'INVALID_FILTER_VALUE', message: filterValueMessage(field, columnType) } }
    }
    if (!filtersResult.ok) {
      return {
        ok: false,
        error: {
          code: 'INVALID_FILTER_FIELD',
          message: `Filter field '${filtersResult.invalidField}' does not exist on this ${kind}`,
        },
      }
    }

    const included = include(url)
    if (!included.ok) return included

    // sortBy is validated above against sortableFieldNames — this version's
    // own labels plus its (version-invariant) system fields — so it is either
    // a label fieldKeys can resolve, or a system field name that already IS
    // its own storage column. The repository re-validates the mapped value
    // against sortableColumns.
    const sortColumn = fieldKeys.labels.includes(sortBy) ? fieldKeys.columnFor(sortBy)! : sortBy

    return {
      ok: true,
      value: {
        page: pagination.page,
        per_page: pagination.per_page,
        sort_by: sortColumn,
        sort_order: sortOrder,
        filters: filtersResult.filters,
        include: included.value,
      },
    }
  }

  return { list, include }
}
