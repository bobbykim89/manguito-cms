import path from 'node:path'
import { mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import type { ParsedField, SchemaRegistry, SystemField } from '@bobbykim/manguito-cms-core'
import { generateSchemaFile } from '../../codegen/index'
import { generateMigration, previewMigration } from '../index'

// The Vitest worker has no terminal, so these runs take the piped path, as
// `manguito migrate` does in CI. drizzle-kit 0.31.10, asked "rename or
// create?" without a terminal, prints an error, exits 0 and writes nothing.

const TMP_DIR = path.resolve(__dirname, '..', '..', '..', 'tests', '.tmp-no-terminal')
const SCHEMA_PATH = path.join(TMP_DIR, 'schema.ts')
const CONFIG_PATH = path.join(TMP_DIR, 'drizzle.config.ts')
const MIGRATIONS_FOLDER = path.join(TMP_DIR, 'migrations')

const SYSTEM_FIELDS: SystemField[] = [
  { name: 'id', db_type: 'uuid', primary_key: true, nullable: false },
  { name: 'created_at', db_type: 'timestamp', default: 'now()', nullable: false },
]

// A text/plain field as parseSchema builds it: db_column.column_name is the
// field's `column ?? name` (parseSchema's `const column = f.column ?? f.name`).
function textField(name: string, column: string = name): ParsedField {
  return {
    name, label: name, field_type: 'text/plain', required: false, nullable: true, order: 0,
    validation: { required: false },
    db_column: { column_name: column, column_type: 'varchar', nullable: true },
    ui_component: { component: 'text-input' },
  }
}

function registryWith(fields: ParsedField[]): SchemaRegistry {
  return {
    routes: { base_paths: [] },
    roles: { roles: [], valid_permissions: [] },
    schemas: {},
    content_types: {
      no_tty: {
        schema_type: 'content-type', name: 'no_tty', label: 'No TTY', source_file: 'no_tty.json',
        only_one: false, default_base_path: 'test', system_fields: SYSTEM_FIELDS, fields, ui: { tabs: [] },
        db: { table_name: 'content_no_tty', junction_tables: [] },
        api: { default_base_path: 'test', http_methods: ['GET'] },
      },
    },
    paragraph_types: {}, taxonomy_types: {}, enum_types: {}, all_schemas: [],
  }
}

function writeConfig(schema = './schema.ts'): void {
  writeFileSync(
    CONFIG_PATH,
    [
      "import { defineConfig } from 'drizzle-kit'",
      'export default defineConfig({',
      `  schema: '${schema}',`,
      `  out: './migrations',`,
      "  dialect: 'postgresql',",
      "  dbCredentials: { url: process.env['DB_URL']! },",
      '})',
    ].join('\n'),
  )
}

function writeSchema(fields: ParsedField[]): void {
  writeFileSync(SCHEMA_PATH, generateSchemaFile(registryWith(fields)))
}

// Every file in the migrations folder with its contents, to compare states.
function folderState(): Record<string, string> {
  if (!existsSync(MIGRATIONS_FOLDER)) return {}
  const state: Record<string, string> = {}
  for (const rel of readdirSync(MIGRATIONS_FOLDER, { recursive: true }) as string[]) {
    const full = path.join(MIGRATIONS_FOLDER, rel)
    try {
      state[rel] = readFileSync(full, 'utf8')
    } catch {
      state[`${rel}/`] = '' // a directory
    }
  }
  return state
}

beforeEach(async () => {
  rmSync(TMP_DIR, { recursive: true, force: true })
  mkdirSync(TMP_DIR, { recursive: true })
  writeConfig()
  writeSchema([textField('title')])
  expect(await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).toHaveLength(1)
})

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true })
})

describe('without a terminal', () => {
  it('generateMigration throws MIGRATION_NEEDS_TERMINAL on a rename and writes nothing', async () => {
    // MUTATION: trust drizzle-kit's exit code, as runGenerate did. It exits 0,
    // so the rename resolves to [] and `migrate` reports success.
    writeSchema([textField('heading')])
    const before = folderState()

    await expect(generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).rejects.toThrow(
      /^MIGRATION_NEEDS_TERMINAL: drizzle-kit needs to ask whether a column or table was renamed, and there is no terminal to ask in\. No migration was written\.$/,
    )
    expect(folderState()).toEqual(before)
  })

  it('previewMigration throws the same and leaves the folder as it was', async () => {
    // MUTATION: detect only on generateMigration's path. `migrate --dry-run`
    // then reports "No new migration would be generated".
    writeSchema([textField('heading')])
    const before = folderState()

    await expect(previewMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).rejects.toThrow(/^MIGRATION_NEEDS_TERMINAL: /)
    expect(folderState()).toEqual(before)
  })

  it('a rename that keeps its column asks nothing and generates nothing', async () => {
    // The hint's first fix: declare "column" as the name it had before.
    // MUTATION: fail every run without a terminal.
    writeSchema([textField('heading', 'title')])

    await expect(generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).resolves.toEqual([])
  })

  it("forwards drizzle-kit's output", async () => {
    // MUTATION: pipe drizzle-kit's output without writing it on. CI logs then
    // lose everything drizzle-kit prints.
    const spy = vi.spyOn(process.stdout, 'write')
    try {
      await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)
      expect(spy.mock.calls.some(([chunk]) => String(chunk).includes('Reading config file'))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('another drizzle-kit failure still throws, without the code', async () => {
    // drizzle-kit 0.31.10 exits 1 for a schema path with no files ("No schema
    // files found for path config"), measured by hand.
    // MUTATION: ignore a non-zero exit on the piped path.
    writeConfig('./missing.ts')

    const error = await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER).then(
      () => null,
      (err: unknown) => err as Error,
    )
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).not.toMatch(/^MIGRATION_NEEDS_TERMINAL/)
  })
})

// drizzle-kit 0.31.10 prints these errors to stderr and exits 0 (measured
// 2026-12-15).
const BROKEN_SCHEMA =
  "import { pgTable, text } from 'drizzle-orm/pg-core'\nexport const t = pgTable('content_no_tty', { a: text( })\n"
const THROWING_SCHEMA =
  "import { pgTable, text } from 'drizzle-orm/pg-core'\nthrow new Error('boom from schema')\nexport const t = pgTable('content_no_tty', { a: text() })\n"

describe('when drizzle-kit prints an error', () => {
  it("generateMigration throws DRIZZLE_KIT_FAILED for a schema that doesn't compile, and writes nothing", async () => {
    // MUTATION: trust drizzle-kit's exit 0, as runGenerate did. `migrate`
    // then prints "No new migration files generated".
    writeFileSync(SCHEMA_PATH, BROKEN_SCHEMA)
    const before = folderState()

    const error = await generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER).then(
      () => null,
      (err: unknown) => err as Error,
    )
    expect(error?.message).toMatch(
      /^DRIZZLE_KIT_FAILED: drizzle-kit generate reported an error\. Its output is above\. First error: Error: Transform failed/,
    )
    // Only the first line: the stack stays in the forwarded output.
    expect(error?.message).not.toContain('\n')
    expect(folderState()).toEqual(before)
  })

  it('generateMigration throws DRIZZLE_KIT_FAILED for a schema that throws while loading', async () => {
    // MUTATION: watch only for "Transform failed". This schema compiles and
    // then throws, and would pass silently.
    writeFileSync(SCHEMA_PATH, THROWING_SCHEMA)

    await expect(generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).rejects.toThrow(
      /^DRIZZLE_KIT_FAILED: .*First error: Error: boom from schema$/,
    )
  })

  it('previewMigration throws the same', async () => {
    // MUTATION: preview stops going through runGenerate's detecting path.
    // `migrate --dry-run` then prints "No new migration would be generated".
    writeFileSync(SCHEMA_PATH, BROKEN_SCHEMA)

    await expect(previewMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).rejects.toThrow(
      /^DRIZZLE_KIT_FAILED: drizzle-kit generate /,
    )
  })
})
