import { describe, it, expect } from 'vitest'
import { buildSchemaRegistry, type DbColumnType } from '@bobbykim/manguito-cms-core'
import { testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import { createColumnTypeLookup, filterValueMessage, isValidFilterValue } from '../filter-values'
import { parseOrThrow } from './relation-cardinality.fixture'

// #173: a filter value is checked against its column's type before it reaches
// Postgres. The formats are strict and documented (see the design spec); rows
// marked "edge" pin a limit measured against Postgres.

// MUTATION for each row: drop the rule for that column type (accept anything),
// or loosen its pattern.
const valid: Array<[DbColumnType, unknown]> = [
  ['uuid', '3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
  ['uuid', '3F2504E0-4F89-41D3-9A0C-0305E82C3301'],
  ['timestamp', '2026-01-31'],
  ['timestamp', '2024-02-29'],
  ['timestamp', '2026-01-31T09:30'],
  ['timestamp', '2026-01-31 09:30:00.123456'],
  ['timestamp', '2026-01-31T09:30:00Z'],
  ['timestamp', '2026-01-31T09:30:00-15:59'], // edge
  ['timestamp', '0001-01-01'], // edge
  ['integer', '-2147483648'], // edge
  ['integer', '2147483647'], // edge
  ['integer', 42],
  ['decimal', '-12.5'],
  ['decimal', '7'],
  ['decimal', 12.5],
  ['boolean', 'true'],
  ['boolean', false],
  ['varchar', 'anything at all'],
  ['text', ''],
  ['uuid', null],
]

const invalid: Array<[DbColumnType, unknown]> = [
  ['uuid', 'not-a-uuid'],
  ['uuid', '{3f2504e0-4f89-41d3-9a0c-0305e82c3301}'],
  ['uuid', '3f2504e04f8941d39a0c0305e82c3301'],
  ['timestamp', 'yesterday'],
  ['timestamp', 'Jan 1 2026'],
  ['timestamp', '2026-02-30'],
  ['timestamp', '2026-02-29'],
  ['timestamp', '2026-13-01'],
  ['timestamp', '0000-01-01'], // edge
  ['timestamp', '2026-01-31T24:00'],
  ['timestamp', '2026-01-31T09:60'],
  ['timestamp', '2026-01-31T09:30:00+16:00'], // edge
  ['timestamp', '2026-01-31T09:30:00.1234567'],
  ['integer', '1.5'],
  ['integer', '2147483648'], // edge
  ['integer', '-2147483649'], // edge
  ['integer', '+5'],
  ['integer', 1.5],
  ['decimal', 'abc'],
  ['decimal', '1e3'],
  ['decimal', 'NaN'],
  ['decimal', '.5'],
  ['boolean', 'yes'],
  ['boolean', 'TRUE'],
  ['boolean', '1'],
  // Postgres can't store U+0000 in text and raises 22021 on the bound value.
  ['varchar', 'a\u0000b'],
  ['text', '\u0000'],
]

describe('isValidFilterValue', () => {
  it.each(valid)('accepts %s %j', (t, v) => expect(isValidFilterValue(t, v)).toBe(true))
  it.each(invalid)('rejects %s %j', (t, v) => expect(isValidFilterValue(t, v)).toBe(false))
})

describe('filterValueMessage', () => {
  it('names the field and the format', () => {
    // MUTATION: a phrase that differs from the documented copy.
    expect(filterValueMessage('created_at', 'timestamp')).toBe(
      "Filter 'created_at' expects an ISO 8601 date or date-time, such as 2026-01-31 or 2026-01-31T09:30:00Z"
    )
    expect(filterValueMessage('id', 'uuid')).toBe("Filter 'id' expects a UUID, such as 3f2504e0-4f89-41d3-9a0c-0305e82c3301")
    expect(filterValueMessage('n', 'integer')).toBe("Filter 'n' expects a whole number from -2147483648 to 2147483647")
    expect(filterValueMessage('s', 'decimal')).toBe("Filter 's' expects a decimal number, such as 12.5")
    expect(filterValueMessage('b', 'boolean')).toBe("Filter 'b' expects true or false")
    expect(filterValueMessage('t', 'varchar')).toBe("Filter 't' expects text without U+0000, a character that cannot be stored")
  })
})

describe('createColumnTypeLookup', () => {
  it('types every storage column, removed fields and system fields included', () => {
    // MUTATION: skipping removed fields (a pinned version may still expose
    // one), keying by label instead of column, or omitting system fields.
    const name = 'content--fvl_item'
    const parsed = parseOrThrow(
      {
        name, label: 'Items', type: 'content-type', default_base_path: 'fvl-items', only_one: false,
        fields: [{ tab: { name: 'main', label: 'Main', fields: [
          { name: 'score', label: 'Score', type: 'float', required: false },
          { name: 'old_count', label: 'Count', type: 'integer', required: false, removed: true },
          { name: 'tags', label: 'Tags', type: 'reference', target: name, rel: 'many-to-many', required: false },
        ] } }],
      },
      'content-type'
    )
    const registry = buildSchemaRegistry([parsed], { base_paths: [] }, testParsedSchema.roles)
    const lookup = createColumnTypeLookup(registry.content_types[name]!)

    expect(lookup('score')).toBe('decimal')
    expect(lookup('old_count')).toBe('integer')
    expect(lookup('created_at')).toBe('timestamp')
    expect(lookup('id')).toBe('uuid')
    expect(lookup('tags')).toBeUndefined() // junction-backed: no column
  })
})
