import type { DbColumnType, FilterValue, FilterOperator } from '@bobbykim/manguito-cms-core'
import { isValidFilterValue, type ColumnTypeOf } from '../filter-values.js'

// Query-param parsing shared by the public and admin content/taxonomy list routes.

// The sortable set. NOT "indexed system fields", despite what this comment used
// to say: db codegen generates no indexes at all, and `title` is an ordinary
// schema field, not a system field — nothing guarantees a content type has one.
// Sorting by a label a type lacks still reaches Postgres and 500s; widening this
// set to any column-backed field is a separate design (see the Stage 1.5 spec).
export const SORTABLE_FIELDS = new Set<string>(['title', 'created_at', 'updated_at'])

// Field types whose values are relations rather than plain columns.
export const RELATION_FIELD_TYPES = new Set([
  'paragraph',
  'reference',
  'image',
  'video',
  'file',
])

export const PAGINATION = {
  DEFAULT_PAGE: 1,
  DEFAULT_PER_PAGE: 10,
  MAX_PER_PAGE: 100,
} as const

export function parsePagination(
  pageStr: string | undefined,
  perPageStr: string | undefined
): { ok: true; page: number; per_page: number } | { ok: false } {
  const page = pageStr !== undefined ? Number(pageStr) : PAGINATION.DEFAULT_PAGE
  const per_page = perPageStr !== undefined ? Number(perPageStr) : PAGINATION.DEFAULT_PER_PAGE

  if (!Number.isInteger(page) || page < 1) return { ok: false }
  if (!Number.isInteger(per_page) || per_page < 1 || per_page > PAGINATION.MAX_PER_PAGE) return { ok: false }
  return { ok: true, page, per_page }
}

export function parseInclude(includeParam: string | undefined): string[] {
  if (!includeParam) return []
  return includeParam
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export function parseFilters(
  url: string,
  validFields: Set<string>,
  columnFor?: (label: string) => string | undefined,
  columnTypeOf?: ColumnTypeOf
):
  | { ok: true; filters: Record<string, FilterValue> }
  | { ok: false; invalidField: string }
  | { ok: false; invalidValue: { field: string; columnType: DbColumnType } } {
  const { searchParams } = new URL(url)
  const filters: Record<string, FilterValue> = {}

  // Filters are validated against LABELS (what the client sends) and emitted as
  // storage keys (what the repository queries). Without a mapper the two are
  // the same, which is the pre-versioning behavior.
  const toKey = (label: string): string => columnFor?.(label) ?? label
  // A value is typed by its STORAGE column, not the label the client sent: a
  // version's label can differ from the column it maps to (#173).
  const badValue = (field: string, storageKey: string, value: string) => {
    const columnType = columnTypeOf?.(storageKey)
    return columnType !== undefined && !isValidFilterValue(columnType, value)
      ? { ok: false as const, invalidValue: { field, columnType } }
      : undefined
  }

  for (const [key, value] of searchParams.entries()) {
    const simpleMatch = /^filter\[([^\]]+)\]$/.exec(key)
    const opMatch = /^filter\[([^\]]+)\]\[([^\]]+)\]$/.exec(key)

    if (simpleMatch) {
      const field = simpleMatch[1]!
      if (!validFields.has(field)) return { ok: false, invalidField: field }
      const storageKey = toKey(field)
      const bad = badValue(field, storageKey, value)
      if (bad) return bad
      const existing = filters[storageKey]
      if (existing !== undefined) {
        filters[storageKey] = Array.isArray(existing)
          ? [...existing, value]
          : [existing as string | number | boolean, value]
      } else {
        filters[storageKey] = value
      }
    } else if (opMatch) {
      const field = opMatch[1]!
      const operator = opMatch[2]!
      if (!validFields.has(field)) return { ok: false, invalidField: field }
      if (!['gt', 'gte', 'lt', 'lte'].includes(operator)) continue
      const storageKey = toKey(field)
      const bad = badValue(field, storageKey, value)
      if (bad) return bad
      const existing = (filters[storageKey] as FilterOperator | undefined) ?? {}
      filters[storageKey] = { ...(existing as FilterOperator), [operator]: value }
    }
  }

  return { ok: true, filters }
}
