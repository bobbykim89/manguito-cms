import { sql } from 'drizzle-orm'

// The database's clock, for created_at/updated_at writes. The system timestamp
// columns are `timestamp` without a time zone, and node-postgres sends a JS
// Date as local time with an offset that the column drops, so a server outside
// UTC stored its own wall clock (#104). now() puts every write on the same clock
// as the columns' DEFAULT now().
export const NOW = sql`now()`
