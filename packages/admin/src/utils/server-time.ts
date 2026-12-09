// Postgres's text for a `timestamp` without a time zone, as the API serves
// created_at and updated_at: `2026-12-09 17:35:16.999476`.
const PG_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/

// The instant a timestamp from the API names. Text with no zone is on the
// database's clock, which is UTC (#126); new Date(text) would read it as the
// browser's local time. Text with a zone keeps it. Returns null for anything
// that isn't a readable time.
export function parseServerTime(value: unknown): Date | null {
  if (typeof value !== 'string' || value === '') return null
  const m = PG_TIMESTAMP.exec(value)
  const date = new Date(m ? `${m[1]}T${m[2]}Z` : value)
  return Number.isNaN(date.getTime()) ? null : date
}

// A server timestamp on the browser's calendar and clock, or a dash when there
// isn't a readable one.
export function formatServerTime(value: unknown, options: Intl.DateTimeFormatOptions): string {
  const date = parseServerTime(value)
  return date ? date.toLocaleString(undefined, options) : '—'
}
