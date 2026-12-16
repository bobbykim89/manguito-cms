import {
  GraphQLEnumType,
  GraphQLInputObjectType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLString,
  GraphQLBoolean,
  GraphQLInt,
  GraphQLFloat,
  type GraphQLInputType,
} from 'graphql'
import type {
  ParsedContentType,
  ParsedTaxonomyType,
  ParsedField,
  FilterValue,
  FilterOperator,
  FieldType,
  DbColumnType,
} from '@bobbykim/manguito-cms-core'
import { isValidFilterValue, type ColumnTypeOf } from '../filter-values.js'
import { graphqlTypeName, buildFieldNameMap } from './naming.js'
import { scalarOutputType } from './type-mapping.js'
import { DateTimeScalar } from './scalars.js'
import { isColumnBacked, type FieldKeyMap } from '../field-keys.js'
import type { ViewField } from './version-view.js'

export const SortOrderEnum = new GraphQLEnumType({
  name: 'SortOrder',
  values: { ASC: { value: 'asc' }, DESC: { value: 'desc' } },
})

// Only these fields are sortable (mirrors the REST SORTABLE_FIELDS).
//
// `value` is the enum's internal value, and it is NOT uniformly a storage
// column: `created_at` / `updated_at` are the snake_case forms of real system
// columns, but `title` is a schema field's LABEL — the same value REST accepts
// in `?sort_by=`. `collectionResolver` maps it to a column through the type's
// FieldKeyMap before the repository builds its ORDER BY.
const SORTABLE: Array<{ gql: string; value: string }> = [
  { gql: 'title', value: 'title' },
  { gql: 'createdAt', value: 'created_at' },
  { gql: 'updatedAt', value: 'updated_at' },
]

/**
 * `fieldKeys` is THIS version's map. `title` in SORTABLE is a schema field's
 * LABEL, not a column, so a version that has no field with that label cannot
 * resolve it — and offering it anyway hands the repository a label that maps
 * to nothing, which surfaces as a 500 from SQL rather than a rejected query.
 * Mirrors `sortableColumnsFor` in versions.ts.
 *
 * `createdAt`/`updatedAt` are real system columns on every content type, so
 * they are always offered and the enum can never end up empty — which
 * GraphQL rejects.
 *
 * With no map, every value is kept: callers that have not threaded a
 * FieldKeyMap through behave exactly as before.
 */
export function buildSortFieldEnum(typeName: string, fieldKeys?: FieldKeyMap): GraphQLEnumType {
  const resolvable = SORTABLE.filter(
    (s) =>
      s.gql === 'createdAt' ||
      s.gql === 'updatedAt' ||
      fieldKeys === undefined ||
      fieldKeys.columnFor(s.value) !== undefined
  )
  return new GraphQLEnumType({
    name: `${typeName}SortField`,
    values: Object.fromEntries(resolvable.map((s) => [s.gql, { value: s.value }])),
  })
}

// A comparable filter input (eq/in/gt/gte/lt/lte) for a given scalar input type.
function comparableFilterInput(name: string, scalar: GraphQLInputType): GraphQLInputObjectType {
  return new GraphQLInputObjectType({
    name,
    fields: {
      eq: { type: scalar },
      in: { type: new GraphQLList(new GraphQLNonNull(scalar)) },
      gt: { type: scalar },
      gte: { type: scalar },
      lt: { type: scalar },
      lte: { type: scalar },
    },
  })
}

function equalityFilterInput(name: string, scalar: GraphQLInputType): GraphQLInputObjectType {
  return new GraphQLInputObjectType({
    name,
    fields: {
      eq: { type: scalar },
      in: { type: new GraphQLList(new GraphQLNonNull(scalar)) },
    },
  })
}

// Shared per-scalar filter inputs (built once).
const StringFilter = equalityFilterInput('StringFilter', GraphQLString)
const BooleanFilter = new GraphQLInputObjectType({
  name: 'BooleanFilter',
  fields: { eq: { type: GraphQLBoolean } },
})
const DateTimeFilter = comparableFilterInput('DateTimeFilter', DateTimeScalar)
const IDFilter = equalityFilterInput('IDFilter', GraphQLString)
const IntFilter = comparableFilterInput('IntFilter', GraphQLInt)
const FloatFilter = comparableFilterInput('FloatFilter', GraphQLFloat)

// Choose a filter input for a field based on its scalar output type.
function filterInputForField(fieldType: FieldType): GraphQLInputObjectType | null {
  const scalar = scalarOutputType(fieldType)
  if (fieldType === 'boolean') return BooleanFilter
  if (fieldType === 'date') return DateTimeFilter
  if (fieldType === 'integer') return IntFilter
  if (fieldType === 'float') return FloatFilter
  if (fieldType === 'reference') return IDFilter
  if (scalar === null) return null // only 'enum' reaches here — not filterable via a scalar input
  return StringFilter
}

// Build the <Type>Filter input. Programmatic fields are excluded (no column).
export function buildFilterInputType(
  type: ParsedContentType | ParsedTaxonomyType,
  viewFields?: ViewField[]
): GraphQLInputObjectType | null {
  const fields: Record<string, { type: GraphQLInputObjectType }> = {}

  // System fields that are filterable columns.
  fields['id'] = { type: IDFilter }
  fields['published'] = { type: BooleanFilter }
  fields['createdAt'] = { type: DateTimeFilter }
  fields['updatedAt'] = { type: DateTimeFilter }
  if (type.schema_type === 'content-type') fields['slug'] = { type: StringFilter }

  // A view states the label THIS version exposes each field under; without
  // one, fall back to the field's own name minus tombstones (Task 2's rule).
  const entries: Array<{ field: ParsedField; exposedAs: string }> =
    viewFields !== undefined
      ? viewFields.map((v) => ({ field: v.field, exposedAs: v.exposedAs }))
      : type.fields.filter((f) => f.removed !== true).map((f) => ({ field: f, exposedAs: f.name }))

  for (const { field: f, exposedAs } of entries) {
    // A field with no column of its own (programmatic, paragraph, a
    // many-to-many reference) has nothing to filter on in this table.
    if (!isColumnBacked(f)) continue
    if (f.field_type === 'image' || f.field_type === 'video' || f.field_type === 'file') continue
    const input = filterInputForField(f.field_type)
    if (input) fields[buildFieldNameMap([exposedAs]).toGraphql(exposedAs)] = { type: input }
  }

  if (Object.keys(fields).length === 0) return null
  return new GraphQLInputObjectType({ name: `${graphqlTypeName(type.name)}Filter`, fields })
}

// Convert a GraphQL filter argument into the repository's filters map, keyed by
// snake_case column. eq → scalar, in → array (OR/IN), gt/gte/lt/lte → operator.
//
// `nameMap.toSchema` only ever recovers the schema field's LABEL (`field.name`)
// from the GraphQL name — that mapping is unaware of storage columns. `columnFor`
// (typically `FieldKeyMap.columnFor`) takes that label the rest of the way to the
// storage column the repository actually filters on. It's optional so callers
// that haven't threaded a FieldKeyMap through yet keep working unchanged: with no
// mapper, or when it returns nothing for a given label, the label itself is used —
// correct as long as it equals its column.
export function translateFilters(
  input: Record<string, unknown> | undefined,
  nameMap: { toSchema(g: string): string },
  columnFor?: (label: string) => string | undefined,
  columnTypeOf?: ColumnTypeOf
):
  | { ok: true; value: Record<string, FilterValue> }
  | { ok: false; error: { field: string; columnType: DbColumnType } } {
  const out: Record<string, FilterValue> = {}
  if (!input) return { ok: true, value: out }

  for (const [gqlField, raw] of Object.entries(input)) {
    if (raw === null || typeof raw !== 'object') continue
    const label = nameMap.toSchema(gqlField)
    const column = columnFor?.(label) ?? label
    const spec = raw as Record<string, unknown>
    // Every value this emits is typed by its STORAGE column (#173). graphql-js
    // has already typed integer, float and boolean values; ids, references
    // and dates arrive as unchecked strings.
    const columnType = columnTypeOf?.(column)
    const fits = (v: unknown) => columnType === undefined || isValidFilterValue(columnType, v)
    const refuse = { ok: false as const, error: { field: gqlField, columnType: columnType! } }

    // eq/in take priority over range operators (gt/gte/lt/lte) when a client sends
    // both in one field filter — the range operators are silently dropped.
    if (spec['eq'] !== undefined) {
      if (!fits(spec['eq'])) return refuse
      out[column] = spec['eq'] as FilterValue
    } else if (Array.isArray(spec['in'])) {
      if (!spec['in'].every(fits)) return refuse
      out[column] = spec['in'] as FilterValue
    } else {
      const op: FilterOperator = {}
      for (const k of ['gt', 'gte', 'lt', 'lte'] as const) {
        if (spec[k] === undefined) continue
        if (!fits(spec[k])) return refuse
        op[k] = spec[k] as number | string
      }
      if (Object.keys(op).length > 0) out[column] = op
    }
  }
  return { ok: true, value: out }
}
