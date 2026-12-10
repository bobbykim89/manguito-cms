import path from 'node:path'
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { describe, it, expect, afterAll } from 'vitest'
import { buildSchemaRegistry } from '@bobbykim/manguito-cms-core'
import { generateSchemaFile } from '../../codegen/index'
import { generateMigration } from '../index'
import { scanMigrationSql } from '../scanner'

// #142: media.reference_count is unused since ADR api/0014, so codegen no longer
// emits it. Existing projects drop it on their next migration, and the scanner
// flags that DROP COLUMN for confirmation. `generate` diffs schema snapshots
// offline, so no database is touched.

const TMP_DIR = path.resolve(__dirname, '..', '..', '..', 'tests', '.tmp-drop-reference-count')
const SCHEMA_PATH = path.join(TMP_DIR, 'schema.ts')
const CONFIG_PATH = path.join(TMP_DIR, 'drizzle.config.ts')
const MIGRATIONS_FOLDER = path.join(TMP_DIR, 'migrations')

// The line codegen emitted for the column before #142.
const REFERENCE_COUNT_LINE = "  reference_count: s.integer('reference_count').notNull().default(0),\n"
const DURATION_LINE = "  duration: s.integer('duration'),\n"

afterAll(() => rmSync(TMP_DIR, { recursive: true, force: true }))

describe('drizzle-kit and the dropped media.reference_count column (#142)', () => {
  it('emits a migration that drops the column, which the scanner flags for confirmation', async () => {
    // MUTATION: keep reference_count in codegen. The schema still has the
    // column, and existing projects keep a column nothing reads.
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
    expect(current).not.toContain('reference_count')
    // What codegen emitted before #142: the column right after duration.
    expect(current).toContain(DURATION_LINE)
    const before = current.replace(DURATION_LINE, DURATION_LINE + REFERENCE_COUNT_LINE)

    writeFileSync(SCHEMA_PATH, before)
    expect((await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).length).toBeGreaterThan(0)

    writeFileSync(SCHEMA_PATH, current)
    const upgrade = await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)
    expect(upgrade.length).toBe(1)
    const text = readFileSync(path.join(MIGRATIONS_FOLDER, upgrade[0]!), 'utf8')
    expect(text).toContain('ALTER TABLE "media" DROP COLUMN "reference_count"')
    expect(scanMigrationSql([{ name: upgrade[0]!, sql: text }]).operations).toEqual([
      { file: upgrade[0]!, operation: 'DROP COLUMN media.reference_count', pattern: 'DROP_COLUMN' },
    ])
  })
})
