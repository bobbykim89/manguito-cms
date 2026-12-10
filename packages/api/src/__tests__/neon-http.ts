import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'

export type PgPool = {
  query(text: string, params: unknown[]): Promise<unknown>
  connect(): Promise<{ query(text: string, params?: unknown[]): Promise<unknown>; release(err?: Error | boolean): void }>
}

// A Drizzle neon-http instance whose client runs against the test database.
// Drizzle's neon-http batch() hands its statements to client.transaction(),
// which Neon runs as one transaction on one connection; this client does the
// same through a pooled node-postgres connection. defaultIsolation models a
// database whose default_transaction_isolation isn't READ COMMITTED;
// afterStatement runs after each statement, so a test can pause a transaction.
export function neonHttpOver(
  nodeDb: DrizzlePostgresInstance,
  defaultIsolation?: 'repeatable read',
  afterStatement?: (index: number) => Promise<void>
): DrizzlePostgresInstance {
  const pool = (nodeDb as unknown as { $client: PgPool }).$client
  type Pending = { text: string; params: unknown[] }
  const query = (text: string, params: unknown[] = []) => ({
    text,
    params,
    then: (onOk: (r: unknown) => unknown, onErr: (e: unknown) => unknown) => pool.query(text, params).then(onOk, onErr),
  })
  const transaction = async (queries: Pending[]) => {
    const client = await pool.connect()
    let failed: Error | undefined
    try {
      if (defaultIsolation) await client.query(`SET default_transaction_isolation = '${defaultIsolation}'`)
      await client.query('BEGIN')
      const results: unknown[] = []
      for (const [i, q] of queries.entries()) {
        results.push(await client.query(q.text, q.params))
        await afterStatement?.(i)
      }
      await client.query('COMMIT')
      return results
    } catch (e) {
      failed = e instanceof Error ? e : new Error(String(e))
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      if (defaultIsolation && !failed) await client.query('RESET default_transaction_isolation')
      // A failed connection is destroyed, not returned to the shared pool.
      client.release(failed)
    }
  }
  return drizzleNeon(Object.assign(query, { query, transaction }) as never) as unknown as DrizzlePostgresInstance
}
