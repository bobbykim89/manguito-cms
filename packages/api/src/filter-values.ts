import type { DbColumnType, ParsedContentType, ParsedTaxonomyType } from '@bobbykim/manguito-cms-core'
import { isUuid } from './uuid.js'

// A filter value is checked against its column's type before it reaches
// Postgres (#173). Postgres would cast the string itself and raise 22P02 /
// 22007 / 22008 / 22003 for one that doesn't fit, which the error handler can
// only answer as a 500. The formats here are strict and documented: a few
// inputs Postgres would also accept (`yesterday`, `yes`, a braced uuid) are
// refused on purpose, so every accepted form can be written down.

/** A storage column's type, or undefined for a name with no column. */
export type ColumnTypeOf = (column: string) => DbColumnType | undefined

// Column types come from the CURRENT definition, keyed by storage column:
// storage is always current's, whichever version's label the client sent.
// Removed fields keep their columns, and a pinned version may still expose
// one. Junction-backed fields have no column, so they get no type.
export function createColumnTypeLookup(type: ParsedContentType | ParsedTaxonomyType): ColumnTypeOf {
  const types = new Map<string, DbColumnType>()
  for (const s of type.system_fields) types.set(s.name, s.db_type)
  for (const f of type.fields) {
    const column = f.db_column
    if (!column || column.junction) continue
    types.set(column.column_name, column.column_type)
  }
  return (column) => types.get(column)
}

const INT_MIN = -2147483648
const INT_MAX = 2147483647
const INTEGER_RE = /^-?\d+$/
const DECIMAL_RE = /^-?\d+(\.\d+)?$/
// YYYY-MM-DD, then optionally T or a space, HH:MM, optional :SS, optional
// .ffffff (1–6 digits), optional Z or ±HH:MM.
const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-](\d{2}):(\d{2}))?)?$/

function daysInMonth(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
}

function isTimestamp(value: string): boolean {
  const m = TIMESTAMP_RE.exec(value)
  if (!m) return false
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  // Postgres refuses year 0000 and an offset past ±15:59.
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return false
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59)) return false
  if (m[6] !== undefined && Number(m[6]) > 59) return false
  if (m[7] !== undefined && (Number(m[7]) > 15 || Number(m[8]) > 59)) return false
  return true
}

function isInteger(value: unknown): boolean {
  const n = typeof value === 'string' && INTEGER_RE.test(value) ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && n >= INT_MIN && n <= INT_MAX
}

// Values from REST are strings; GraphQL has already typed integer, float and
// boolean values, so those arrive as numbers and booleans. An explicit null
// (GraphQL `eq: null`) is left alone: it matches nothing, as it did before.
export function isValidFilterValue(columnType: DbColumnType, value: unknown): boolean {
  if (value === null) return true
  switch (columnType) {
    case 'varchar':
    case 'text':
      // Postgres can't hold U+0000 in text and raises 22021 on the bound
      // value; writes refuse it too (field-values.ts).
      return typeof value !== 'string' || !value.includes('\u0000')
    case 'uuid':
      return isUuid(value)
    case 'timestamp':
      return typeof value === 'string' && isTimestamp(value)
    case 'integer':
      return isInteger(value)
    case 'decimal':
      return typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && DECIMAL_RE.test(value)
    case 'boolean':
      return typeof value === 'boolean' || value === 'true' || value === 'false'
  }
}

const EXPECTED: Record<DbColumnType, string> = {
  uuid: 'a UUID, such as 3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  timestamp: 'an ISO 8601 date or date-time, such as 2026-01-31 or 2026-01-31T09:30:00Z',
  integer: `a whole number from ${INT_MIN} to ${INT_MAX}`,
  decimal: 'a decimal number, such as 12.5',
  boolean: 'true or false',
  varchar: 'text without U+0000, a character that cannot be stored',
  text: 'text without U+0000, a character that cannot be stored',
}

/** `field` is the name the client sent: a version's label, or a GraphQL name. */
export function filterValueMessage(field: string, columnType: DbColumnType): string {
  return `Filter '${field}' expects ${EXPECTED[columnType]}`
}
