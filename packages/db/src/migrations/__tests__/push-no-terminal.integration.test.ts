import path from 'node:path'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import { createPostgresAdapter } from '../../adapters/postgres'
import { runDevMigration } from '../index'

const DB_URL = process.env['DB_URL']

if (!DB_URL) {
  throw new Error('DB_URL must be set in .env.test before running integration tests')
}

function withDatabase(url: string, dbName: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${dbName}`
  return parsed.toString()
}

// drizzle-kit push compares the whole database with the schema file, so in the
// shared test database it would offer to drop every other table. This suite
// gets a database of its own. ADMIN_URL points at the always-present
// `postgres` database to CREATE/DROP it.
const PUSH_DB = 'manguito_test_push_no_terminal'
const ADMIN_URL = withDatabase(DB_URL, 'postgres')
const PUSH_DB_URL = withDatabase(DB_URL, PUSH_DB)

async function onAdmin(statement: string): Promise<void> {
  const admin = createPostgresAdapter({ url: ADMIN_URL })
  await admin.connect()
  await admin.getDb().execute(sql.raw(statement))
  await admin.disconnect()
}

const TMP_DIR = path.resolve(__dirname, '..', '..', '..', 'tests', '.tmp-push-no-terminal')
const SCHEMA_PATH = path.join(TMP_DIR, 'schema.ts')
const CONFIG_PATH = path.join(TMP_DIR, 'drizzle.config.ts')

function writeSchema(...columns: string[]): void {
  const fields = columns.map((c) => `${c}: text('${c}')`).join(', ')
  writeFileSync(
    SCHEMA_PATH,
    [
      "import { pgTable, text } from 'drizzle-orm/pg-core'",
      `export const posts = pgTable('posts', { id: text('id').primaryKey()${fields ? `, ${fields}` : ''} })`,
      '',
    ].join('\n'),
  )
}

const PUSH_NEEDS_TERMINAL_MESSAGE =
  /^PUSH_NEEDS_TERMINAL: drizzle-kit push needs to ask a question, such as whether a column or table was renamed or whether to drop data, and there is no terminal to ask in\. The database was not changed\.$/

async function onPushDb(statement: string): Promise<void> {
  const db = createPostgresAdapter({ url: PUSH_DB_URL })
  await db.connect()
  try {
    await db.getDb().execute(sql.raw(statement))
  } finally {
    await db.disconnect()
  }
}

async function postsColumns(): Promise<string[]> {
  const db = createPostgresAdapter({ url: PUSH_DB_URL })
  await db.connect()
  try {
    const result = await db.getDb().execute(
      sql.raw(`SELECT column_name FROM information_schema.columns WHERE table_name = 'posts' ORDER BY column_name`),
    )
    return result.rows.map((row) => (row as { column_name: string }).column_name)
  } finally {
    await db.disconnect()
  }
}

beforeAll(async () => {
  await onAdmin(`DROP DATABASE IF EXISTS ${PUSH_DB} WITH (FORCE)`)
  await onAdmin(`CREATE DATABASE ${PUSH_DB}`)
  rmSync(TMP_DIR, { recursive: true, force: true })
  mkdirSync(TMP_DIR, { recursive: true })
  writeFileSync(
    CONFIG_PATH,
    [
      "import { defineConfig } from 'drizzle-kit'",
      'export default defineConfig({',
      "  schema: './schema.ts',",
      "  dialect: 'postgresql',",
      `  dbCredentials: { url: ${JSON.stringify(PUSH_DB_URL)} },`,
      '})',
    ].join('\n'),
  )
})

afterAll(async () => {
  rmSync(TMP_DIR, { recursive: true, force: true })
  await onAdmin(`DROP DATABASE IF EXISTS ${PUSH_DB} WITH (FORCE)`)
})

describe('runDevMigration without a terminal', () => {
  it('throws PUSH_NEEDS_TERMINAL on a rename and leaves the column as it was', async () => {
    // MUTATION: leave runDevMigration on execSync, detecting only in
    // runGenerate. drizzle-kit push then exits without changing anything and
    // `manguito dev` carries on as if the schema were applied.
    writeSchema('title')
    await runDevMigration(CONFIG_PATH)
    expect(await postsColumns()).toEqual(['id', 'title'])

    writeSchema('headline')
    await expect(runDevMigration(CONFIG_PATH)).rejects.toThrow(PUSH_NEEDS_TERMINAL_MESSAGE)
    expect(await postsColumns()).toEqual(['id', 'title'])
  })

  it('throws PUSH_NEEDS_TERMINAL when dropping a column with data, and keeps the data', async () => {
    // drizzle-kit push also asks "Do you still want to push changes?" before
    // dropping a column that holds rows, through the same prompt renderer.
    // MUTATION: a message that names only renames. Nothing was renamed here,
    // so it would send the developer looking for the wrong problem.
    writeSchema('title', 'summary')
    await runDevMigration(CONFIG_PATH)
    await onPushDb(`INSERT INTO posts (id, title, summary) VALUES ('1', 'Hello', 'kept')`)

    writeSchema('title')
    await expect(runDevMigration(CONFIG_PATH)).rejects.toThrow(PUSH_NEEDS_TERMINAL_MESSAGE)
    expect(await postsColumns()).toEqual(['id', 'summary', 'title'])
  })

  it("throws DRIZZLE_KIT_FAILED for a schema that doesn't compile", async () => {
    // drizzle-kit push prints the error and exits 0 (measured 2026-12-15).
    // MUTATION: detect printed errors only in runGenerate. `manguito dev`
    // then starts on a database that doesn't match the schema.
    writeFileSync(
      SCHEMA_PATH,
      "import { pgTable, text } from 'drizzle-orm/pg-core'\nexport const posts = pgTable('posts', { id: text( })\n",
    )

    await expect(runDevMigration(CONFIG_PATH)).rejects.toThrow(
      /^DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed\. Its output is above\. First error: Error: Transform failed/,
    )
  })

  it('throws DRIZZLE_KIT_FAILED when a statement fails partway', async () => {
    // drizzle-kit push runs its statements without a transaction; when one
    // fails, pg prints "error: …" (DatabaseError's name is 'error') and
    // drizzle-kit exits 0.
    // MUTATION: match only names ending in "Error". `manguito dev` then
    // reports the schema applied over a database that rejected it.
    // Keeps every column, so drizzle-kit has no question to ask: only the
    // type change, which the existing text can't be cast to.
    writeSchema('title', 'summary')
    await runDevMigration(CONFIG_PATH)
    await onPushDb(`INSERT INTO posts (id, title) VALUES ('partway', 'not a number')`)
    writeFileSync(
      SCHEMA_PATH,
      [
        "import { pgTable, text, integer } from 'drizzle-orm/pg-core'",
        "export const posts = pgTable('posts', { id: text('id').primaryKey(), title: integer('title'), summary: text('summary') })",
        '',
      ].join('\n'),
    )

    await expect(runDevMigration(CONFIG_PATH)).rejects.toThrow(
      /^DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed\. .*First error: error: /,
    )
  })
})
