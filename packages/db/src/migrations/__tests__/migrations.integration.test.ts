import path from 'node:path'
import { mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { sql } from 'drizzle-orm'
import type { SchemaRegistry, SystemField } from '@bobbykim/manguito-cms-core'
import { generateSchemaFile } from '../../codegen/index'
import { createPostgresAdapter } from '../../adapters/postgres'
import type { DrizzlePostgresInstance, MigrationRunnerOptions } from '../../types'
import {
  getMigrationStatus,
  generateMigration,
  applyMigrations,
} from '../index'

const DB_URL = process.env['DB_URL']

if (!DB_URL) {
  throw new Error('DB_URL must be set in .env.test before running integration tests')
}

function withDatabase(url: string, dbName: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${dbName}`
  return parsed.toString()
}

// This suite applies a migration that creates the system tables, so it runs in
// a dedicated database (see beforeAll), as the seeder suite does. In the shared
// one it would have to drop them first, and DROP ... CASCADE takes every other
// table's foreign keys to them along (#147). ADMIN_URL points at the
// always-present `postgres` database to CREATE/DROP the throwaway one.
const MIGRATIONS_DB = 'manguito_test_migrations'
const ADMIN_URL = withDatabase(DB_URL, 'postgres')
const MIGRATIONS_DB_URL = withDatabase(DB_URL, MIGRATIONS_DB)

async function onAdmin(statement: string): Promise<void> {
  const admin = createPostgresAdapter({ url: ADMIN_URL })
  await admin.connect()
  await admin.getDb().execute(sql.raw(statement))
  await admin.disconnect()
}

// ─── Temp directory ───────────────────────────────────────────────────────────

const TMP_DIR = path.resolve(__dirname, '..', '..', '..', 'tests', '.tmp-migrations')
const SCHEMA_PATH = path.join(TMP_DIR, 'schema.ts')
const CONFIG_PATH = path.join(TMP_DIR, 'drizzle.config.ts')
const MIGRATIONS_FOLDER = path.join(TMP_DIR, 'migrations')
const MIGRATIONS_TABLE = '__manguito_migrations_test'

// ─── Minimal schema fixture ───────────────────────────────────────────────────

const SYSTEM_FIELDS: SystemField[] = [
  { name: 'id', db_type: 'uuid', primary_key: true, nullable: false },
  { name: 'created_at', db_type: 'timestamp', default: 'now()', nullable: false },
]

const MINIMAL_REGISTRY: SchemaRegistry = {
  routes: { base_paths: [] },
  roles: { roles: [], valid_permissions: [] },
  schemas: {},
  content_types: {
    mig_test: {
      schema_type: 'content-type',
      name: 'mig_test',
      label: 'Migration Test',
      source_file: 'mig_test.json',
      only_one: false,
      default_base_path: 'test',
      system_fields: SYSTEM_FIELDS,
      fields: [],
      ui: { tabs: [] },
      db: { table_name: 'content_mig_test', junction_tables: [] },
      api: {
        default_base_path: 'test',
        http_methods: ['GET'],
        collection_path: '/test',
        item_path: '/test/:id',
      },
    },
  },
  paragraph_types: {},
  taxonomy_types: {},
  enum_types: {},
  all_schemas: [],
}

// ─── Suite setup ──────────────────────────────────────────────────────────────

// A table in the shared test database that holds a foreign key to the shared
// `media` table, as globalSetup's content tables do. This suite must leave it
// alone (#147).
const shared = createPostgresAdapter({ url: DB_URL })
const CANARY_TABLE = 'mig147_canary'
const CANARY_FK = 'mig147_canary_media_fk'

let db: DrizzlePostgresInstance
let adapterConnected = false
let sharedConnected = false
const adapter = createPostgresAdapter({ url: MIGRATIONS_DB_URL })

const migrationOptions: MigrationRunnerOptions = {
  migrationsTable: MIGRATIONS_TABLE,
  migrationsFolder: MIGRATIONS_FOLDER,
}

beforeAll(async () => {
  await onAdmin(`DROP DATABASE IF EXISTS ${MIGRATIONS_DB} WITH (FORCE)`)
  await onAdmin(`CREATE DATABASE ${MIGRATIONS_DB}`)
  // The drizzle config reads MIGRATIONS_DB_URL, which the drizzle-kit child
  // process inherits from here.
  process.env['MIGRATIONS_DB_URL'] = MIGRATIONS_DB_URL
  mkdirSync(TMP_DIR, { recursive: true })
  writeFileSync(SCHEMA_PATH, generateSchemaFile(MINIMAL_REGISTRY))
  // Use relative paths — drizzle-kit migrate prepends './' to absolute out paths,
  // producing './/absolute/path' which causes ENOENT on snapshot reads.
  writeFileSync(
    CONFIG_PATH,
    [
      "import { defineConfig } from 'drizzle-kit'",
      'export default defineConfig({',
      `  schema: './schema.ts',`,
      `  out: './migrations',`,
      "  dialect: 'postgresql',",
      "  dbCredentials: { url: process.env['MIGRATIONS_DB_URL']! },",
      `  migrations: { table: '${MIGRATIONS_TABLE}', schema: 'public' },`,
      '})',
    ].join('\n'),
  )

  await adapter.connect()
  adapterConnected = true
  db = adapter.getDb()

  await shared.connect()
  sharedConnected = true
  await shared.getDb().execute(sql.raw(`DROP TABLE IF EXISTS ${CANARY_TABLE}`))
  await shared.getDb().execute(
    sql.raw(`CREATE TABLE ${CANARY_TABLE} (media_id uuid CONSTRAINT ${CANARY_FK} REFERENCES media(id))`),
  )
}, 60_000)

// Tears down only what beforeAll got to, and removes the canary from the shared
// database first, so a failed setup or a failed DROP DATABASE neither hides its
// own error nor leaves the canary behind.
afterAll(async () => {
  try {
    if (sharedConnected) {
      await shared.getDb().execute(sql.raw(`DROP TABLE IF EXISTS ${CANARY_TABLE}`))
      await shared.disconnect()
    }
  } finally {
    if (adapterConnected) await adapter.disconnect()
    await onAdmin(`DROP DATABASE IF EXISTS ${MIGRATIONS_DB} WITH (FORCE)`)
    rmSync(TMP_DIR, { recursive: true, force: true })
  }
}, 60_000)

// ─── getMigrationStatus — fresh state ────────────────────────────────────────

describe('getMigrationStatus', () => {
  it('returns empty applied and pending lists when migrations table does not exist and folder is absent', async () => {
    const status = await getMigrationStatus(db, {
      migrationsTable: '__nonexistent_migrations_xyz__',
      migrationsFolder: path.join(TMP_DIR, '__nonexistent_folder__'),
    })

    expect(status.applied).toEqual([])
    expect(status.pending).toEqual([])
  })

  it('returns only pending when migration files exist but none are applied yet', async () => {
    // generateMigration writes .sql files into MIGRATIONS_FOLDER
    await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)

    const sqlFiles = readdirSync(MIGRATIONS_FOLDER).filter((f) =>
      f.endsWith('.sql'),
    )
    expect(sqlFiles.length).toBeGreaterThan(0)

    // Nothing applied yet → all files should be pending
    const status = await getMigrationStatus(db, migrationOptions)
    expect(status.applied).toEqual([])
    expect(status.pending.length).toBe(sqlFiles.length)
  }, 30_000)
})

// ─── applyMigrations — full cycle ─────────────────────────────────────────────

describe('applyMigrations', () => {
  it('runs without error and getMigrationStatus reflects applied migrations', async () => {
    await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)

    const sqlFilesBefore = readdirSync(MIGRATIONS_FOLDER).filter((f) =>
      f.endsWith('.sql'),
    )
    expect(sqlFilesBefore.length).toBeGreaterThan(0)

    const result = await applyMigrations(CONFIG_PATH, db, migrationOptions)

    // applyMigrations returns applied count and zero skipped
    expect(result.skipped).toBe(0)

    // After apply, the content_mig_test table should exist
    const exists = await adapter.tableExists('content_mig_test')
    expect(exists).toBe(true)

    // getMigrationStatus should show no pending migrations
    const status = await getMigrationStatus(db, migrationOptions)
    expect(status.pending).toEqual([])
  }, 60_000)
})

// ─── The shared test database (#147) ──────────────────────────────────────────

describe('the shared test database', () => {
  // MUTATION: run the suite against the shared database again. Dropping its
  // system tables with CASCADE removes this foreign key, and globalSetup's own
  // keys to them, and the next migration that re-creates one fails.
  it('keeps the foreign keys other tables hold to its system tables (#147)', async () => {
    const result = await shared
      .getDb()
      .execute(sql`SELECT 1 FROM pg_constraint WHERE conname = ${CANARY_FK} AND contype = 'f'`)
    expect(result.rows).toHaveLength(1)
  })
})
