// Postgres reports why a statement failed as a SQLSTATE code (23503 foreign-key
// violation, 23505 unique violation). Drizzle wraps the driver error, so the
// code sits on the error itself or a few causes down.
export function hasSqlState(err: unknown, code: string): boolean {
  let e: unknown = err
  for (let depth = 0; depth < 3 && typeof e === 'object' && e !== null; depth++) {
    if ((e as { code?: unknown }).code === code) return true
    e = (e as { cause?: unknown }).cause
  }
  return false
}
