import type { ParsedContentType, ParsedTaxonomyType } from '../parser/parseSchema.js'

// Not float: a decimal column reads back as Postgres prints it ("4.5000"), so
// it would never equal the upstream key's "4.5".
const MATCHABLE_FIELD_TYPES = new Set(['text/plain', 'integer', 'enum'])

/**
 * Names a batch resolver's `match.field` may use on a schema: `id`, `slug`
 * (content types only), then every live text/plain, integer or enum field in
 * declaration order.
 */
export function matchableFieldNames(schema: ParsedContentType | ParsedTaxonomyType): string[] {
  const names = ['id']
  if (schema.schema_type === 'content-type') names.push('slug')
  for (const f of schema.fields) {
    if (f.removed !== true && MATCHABLE_FIELD_TYPES.has(f.field_type)) names.push(f.name)
  }
  return names
}
