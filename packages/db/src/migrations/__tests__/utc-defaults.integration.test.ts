import path from 'node:path'
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { describe, it, expect, afterAll } from 'vitest'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import { generateSchemaFile } from '../../codegen/index'
import { generateMigration } from '../index'
import { scanMigrationSql } from '../scanner'

// #128: the timestamp defaults moved from now() to timezone('utc'::text, now()).
// Existing projects only get the new defaults if drizzle-kit emits a migration
// for them, and that migration must go through without the scanner's
// destructive-change prompt. `generate` diffs schema snapshots offline, so no
// database is touched.

const TMP_DIR = path.resolve(__dirname, '..', '..', '..', 'tests', '.tmp-utc-defaults')
const SCHEMA_PATH = path.join(TMP_DIR, 'schema.ts')
const CONFIG_PATH = path.join(TMP_DIR, 'drizzle.config.ts')
const MIGRATIONS_FOLDER = path.join(TMP_DIR, 'migrations')

afterAll(() => rmSync(TMP_DIR, { recursive: true, force: true }))

describe('drizzle-kit and the UTC timestamp defaults (#128)', () => {
  it('emits a non-destructive migration that sets each timestamp default to UTC', async () => {
    // MUTATION: keep .defaultNow() in codegen. The two schemas are then the
    // same, no migration is emitted, and existing projects keep stamping the
    // session's local time.
    rmSync(TMP_DIR, { recursive: true, force: true })
    mkdirSync(TMP_DIR, { recursive: true })
    writeFileSync(
      CONFIG_PATH,
      [
        "import { defineConfig } from 'drizzle-kit'",
        'export default defineConfig({',
        "  schema: './schema.ts',",
        "  out: './migrations',",
        "  dialect: 'postgresql',",
        "  dbCredentials: { url: 'postgresql://unused:unused@localhost:1/unused' },",
        '})',
      ].join('\n')
    )

    const current = generateSchemaFile(buildSchemaRegistry([], { base_paths: [] }, { roles: [], valid_permissions: [] }))
    // What codegen emitted before #128.
    const before = current.replaceAll(".default(sql`timezone('utc'::text, now())`)", '.defaultNow()')
    expect(before).not.toBe(current)

    writeFileSync(SCHEMA_PATH, before)
    expect((await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).length).toBeGreaterThan(0)

    writeFileSync(SCHEMA_PATH, current)
    const upgrade = await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)
    expect(upgrade.length).toBe(1)
    const text = readFileSync(path.join(MIGRATIONS_FOLDER, upgrade[0]!), 'utf8')
    for (const table of ['media', 'base_paths', 'roles', 'users']) {
      for (const column of ['created_at', 'updated_at']) {
        expect(text).toContain(`ALTER TABLE "${table}" ALTER COLUMN "${column}" SET DEFAULT timezone('utc'::text, now())`)
      }
    }
    expect(scanMigrationSql([{ name: upgrade[0]!, sql: text }]).hasDestructiveOperations).toBe(false)
  })
})
