// The canonical 8-4-4-4-12 hex form, which Postgres's uuid type accepts.
// Anything else fails the uuid cast (SQLSTATE 22P02) inside the query.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v)
}
