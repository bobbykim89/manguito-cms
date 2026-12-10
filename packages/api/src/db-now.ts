import { sql } from 'drizzle-orm'

// The current time in UTC, for created_at/updated_at writes. The system
// timestamp columns are `timestamp` without a time zone, so they store whatever
// wall-clock text they are given:
// - node-postgres sends a JS Date as local time with an offset the column
//   drops, so a server outside UTC stored its own wall clock (#104);
// - now() converts to the database session's time zone, so a database set to a
//   local zone stored that zone's wall clock (#128).
// timezone('utc', now()) is UTC whatever either zone is. The columns' DEFAULTs
// use the same expression (db codegen, spelled as Postgres stores it), and the
// admin reads the text as UTC.
export const NOW = sql`timezone('utc'::text, now())`
