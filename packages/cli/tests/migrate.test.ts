import { resolve } from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PromptAdapter } from '../src/utils/prompt.js'

vi.mock('../src/utils/env.js', () => ({ loadEnvFile: vi.fn() }))
vi.mock('../src/utils/config.js', () => ({
  resolveConfig: vi.fn().mockResolvedValue({
    schema: { base_path: '/fake/schemas' },
    migrations: undefined,
    db: {},
    storage: {},
    server: {},
    api: { prefix: '/api', media: undefined },
    admin: { prefix: '/admin' },
  }),
}))
vi.mock('../src/codegen/drizzle-config.js', () => ({ generateDrizzleConfig: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/commands/build.js', () => ({
  runBuild: vi.fn().mockResolvedValue(undefined),
  needsRebuild: vi.fn().mockResolvedValue(false),
}))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  readFile: vi.fn(),
}))
vi.mock('@bobbykim/manguito-cms-db', () => ({
  getMigrationStatus: vi.fn().mockResolvedValue({ applied: [], pending: [] }),
  generateMigration: vi.fn().mockResolvedValue([]),
  previewMigration: vi.fn().mockResolvedValue([]),
  scanMigrationSql: vi.fn().mockReturnValue({ hasDestructiveOperations: false, operations: [] }),
  applyMigrations: vi.fn().mockResolvedValue({ applied: 0, skipped: 0 }),
  scanMigrationFiles: vi.fn().mockReturnValue({ hasDestructiveOperations: false, operations: [] }),
  seedSystemTables: vi.fn().mockResolvedValue({
    roles: { inserted: 0, updated: 0, deleted: 0 },
    base_paths: { inserted: 0, updated: 0, deleted: 0 },
  }),
  createPostgresAdapter: vi.fn(),
  sql: vi.fn(),
  MIGRATION_NEEDS_TERMINAL: 'MIGRATION_NEEDS_TERMINAL',
  PUSH_NEEDS_TERMINAL: 'PUSH_NEEDS_TERMINAL',
  DRIZZLE_KIT_FAILED: 'DRIZZLE_KIT_FAILED',
}))
vi.mock('@bobbykim/manguito-cms-core', () => ({
  walkSchemaDirectory: vi.fn().mockReturnValue({ ok: true, value: [] }),
  parseSchema: vi.fn(),
  parseRoles: vi.fn().mockReturnValue({ ok: true, value: [] }),
  parseRoutes: vi.fn().mockReturnValue({ ok: true, value: [] }),
  buildSchemaRegistry: vi.fn().mockReturnValue({}),
  loadSchemaFile: vi.fn().mockReturnValue({ ok: true, value: '{}' }),
}))

import { runMigrate } from '../src/commands/migrate.js'
import {
  getMigrationStatus,
  generateMigration,
  previewMigration,
  applyMigrations,
  scanMigrationFiles,
  scanMigrationSql,
  seedSystemTables,
} from '@bobbykim/manguito-cms-db'
import {
  walkSchemaDirectory,
  parseSchema,
  parseRoles,
  parseRoutes,
  buildSchemaRegistry,
  loadSchemaFile,
} from '@bobbykim/manguito-cms-core'
import { readFile } from 'node:fs/promises'
import { resolveConfig } from '../src/utils/config.js'
import { generateDrizzleConfig } from '../src/codegen/drizzle-config.js'

const MIGRATIONS_FOLDER = '/fake/migrations'
const CONFIG_PATH = '/fake/dist/generated/drizzle.config.ts'

function makeDeps(overrides: Partial<Parameters<typeof runMigrate>[1]> = {}): Parameters<typeof runMigrate>[1] {
  const mockExecute = vi.fn().mockResolvedValue({ rows: [] })
  const mockDb = {
    connect: vi.fn().mockResolvedValue(undefined),
    getDb: vi.fn().mockReturnValue({ execute: mockExecute }),
    isConnected: vi.fn().mockReturnValue(true),
    tableExists: vi.fn().mockResolvedValue(true),
  }
  const mockPrompt: PromptAdapter = {
    input: vi.fn().mockResolvedValue(''),
    password: vi.fn().mockResolvedValue(''),
    confirm: vi.fn().mockResolvedValue(true),
    select: vi.fn().mockResolvedValue(''),
  }
  return {
    buildRunner: vi.fn().mockResolvedValue(undefined),
    needsRebuild: vi.fn().mockResolvedValue(false),
    db: mockDb as unknown as Parameters<typeof runMigrate>[1]['db'],
    migrationsFolder: MIGRATIONS_FOLDER,
    configPath: CONFIG_PATH,
    prompt: mockPrompt,
    ...overrides,
  }
}

describe('runMigrate', () => {
  const MOCK_CONFIG = {
    schema: { base_path: '/fake/schemas' },
    migrations: undefined,
    db: {},
    storage: {},
    server: {},
    api: { prefix: '/api', media: undefined },
    admin: { prefix: '/admin' },
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(resolveConfig).mockResolvedValue(MOCK_CONFIG as never)
    vi.mocked(generateDrizzleConfig).mockResolvedValue(undefined)
    vi.mocked(getMigrationStatus).mockResolvedValue({ applied: [], pending: [] })
    vi.mocked(generateMigration).mockResolvedValue([])
    vi.mocked(applyMigrations).mockResolvedValue({ applied: 0, skipped: 0 })
    vi.mocked(scanMigrationFiles).mockReturnValue({ hasDestructiveOperations: false, operations: [] })
    vi.mocked(previewMigration).mockResolvedValue([])
    vi.mocked(scanMigrationSql).mockReturnValue({ hasDestructiveOperations: false, operations: [] })
    vi.mocked(seedSystemTables).mockResolvedValue({
      roles: { inserted: 0, updated: 0, deleted: 0 },
      base_paths: { inserted: 0, updated: 0, deleted: 0 },
    })
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [] })
    vi.mocked(loadSchemaFile).mockReturnValue({ ok: true, value: '{}' })
    vi.mocked(parseRoles).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(parseRoutes).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(buildSchemaRegistry).mockReturnValue({} as never)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })

  describe('--status', () => {
    it('calls getMigrationStatus and does not trigger build or needsRebuild', async () => {
      vi.mocked(getMigrationStatus).mockResolvedValue({
        applied: ['0001_initial.sql'],
        pending: [],
      })
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      const deps = makeDeps()

      await expect(runMigrate({ status: true }, deps)).rejects.toThrow('process.exit')

      expect(getMigrationStatus).toHaveBeenCalled()
      expect(deps.buildRunner).not.toHaveBeenCalled()
      expect(deps.needsRebuild).not.toHaveBeenCalled()
      exitSpy.mockRestore()
    })
  })

  describe('standard flow — no destructive ops', () => {
    it('calls all steps in order and succeeds', async () => {
      vi.mocked(generateMigration).mockResolvedValue([])
      vi.mocked(applyMigrations).mockResolvedValue({ applied: 0, skipped: 0 })
      vi.mocked(seedSystemTables).mockResolvedValue({
        roles: { inserted: 0, updated: 0, deleted: 0 },
        base_paths: { inserted: 0, updated: 0, deleted: 0 },
      })
      const deps = makeDeps()

      await runMigrate({}, deps)

      expect(deps.needsRebuild).toHaveBeenCalled()
      expect(generateMigration).toHaveBeenCalled()
      expect(applyMigrations).toHaveBeenCalled()
      expect(seedSystemTables).toHaveBeenCalled()
    })

    it('asks needsRebuild about the configured schema folder', async () => {
      // MUTATION: calling deps.needsRebuild() without the folder (build.ts then
      // falls back to <cwd>/schemas) leaves schema.base_path unchecked
      vi.mocked(generateMigration).mockResolvedValue([])
      vi.mocked(applyMigrations).mockResolvedValue({ applied: 0, skipped: 0 })
      vi.mocked(seedSystemTables).mockResolvedValue({
        roles: { inserted: 0, updated: 0, deleted: 0 },
        base_paths: { inserted: 0, updated: 0, deleted: 0 },
      })
      const deps = makeDeps()
      await runMigrate({}, deps)
      expect(deps.needsRebuild).toHaveBeenCalledWith(resolve(process.cwd(), '/fake/schemas'))
    })

    it('skips buildRunner when needsRebuild returns false', async () => {
      const deps = makeDeps()
      vi.mocked(deps.needsRebuild).mockResolvedValue(false)

      await runMigrate({}, deps)

      expect(deps.buildRunner).not.toHaveBeenCalled()
    })

    it('runs buildRunner when needsRebuild returns true', async () => {
      const deps = makeDeps()
      vi.mocked(deps.needsRebuild).mockResolvedValue(true)

      await runMigrate({}, deps)

      expect(deps.buildRunner).toHaveBeenCalled()
    })
  })

  describe('destructive ops without --force', () => {
    it('calls prompt.confirm when destructive ops are found', async () => {
      vi.mocked(generateMigration).mockResolvedValueOnce(['0002_drop_col.sql'])
      vi.mocked(scanMigrationFiles).mockReturnValueOnce({
        hasDestructiveOperations: true,
        operations: [{ operation: 'DROP COLUMN blog_post.summary', file: '0002_drop_col.sql', pattern: 'DROP_COLUMN' as const }],
      })
      const deps = makeDeps()

      await runMigrate({}, deps)

      expect(deps.prompt.confirm).toHaveBeenCalled()
    })
  })

  describe('pending migrations generated earlier', () => {
    it('are scanned before applying, though this run generates nothing', async () => {
      // MUTATION: scan only the files this run generated. A destructive
      // migration an older --dry-run left in migrations/ is then applied with
      // no warning and no prompt.
      vi.mocked(generateMigration).mockResolvedValueOnce([])
      vi.mocked(getMigrationStatus).mockResolvedValue({ applied: [], pending: ['0001_left_behind.sql'] })
      const deps = makeDeps()

      await runMigrate({}, deps)

      expect(scanMigrationFiles).toHaveBeenCalledWith([`${MIGRATIONS_FOLDER}/0001_left_behind.sql`])
    })
  })

  describe('destructive ops with --force', () => {
    it('does not call prompt.confirm and continues immediately', async () => {
      vi.mocked(generateMigration).mockResolvedValueOnce(['0002_drop_col.sql'])
      vi.mocked(scanMigrationFiles).mockReturnValueOnce({
        hasDestructiveOperations: true,
        operations: [{ operation: 'DROP COLUMN blog_post.summary', file: '0002_drop_col.sql', pattern: 'DROP_COLUMN' as const }],
      })
      const deps = makeDeps()

      await runMigrate({ force: true }, deps)

      expect(deps.prompt.confirm).not.toHaveBeenCalled()
      expect(applyMigrations).toHaveBeenCalled()
    })
  })

  describe('--dry-run', () => {
    it('does not call applyMigrations or seedSystemTables', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      const deps = makeDeps()

      await expect(runMigrate({ dryRun: true }, deps)).rejects.toThrow('process.exit')

      expect(applyMigrations).not.toHaveBeenCalled()
      expect(seedSystemTables).not.toHaveBeenCalled()
      exitSpy.mockRestore()
    })

    it('previews the migration instead of generating it, and prints its SQL', async () => {
      // MUTATION: generate with generateMigration and print the new files (the
      // dry run before #72). The .sql, snapshot and journal then stay in
      // migrations/ although the output says nothing was written.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(previewMigration).mockResolvedValue([
        { name: '0001_add_note.sql', sql: 'ALTER TABLE "content_post" ADD COLUMN "note" varchar(255);' },
      ])

      await expect(runMigrate({ dryRun: true }, makeDeps())).rejects.toThrow('process.exit')

      expect(previewMigration).toHaveBeenCalledWith(CONFIG_PATH, MIGRATIONS_FOLDER)
      expect(generateMigration).not.toHaveBeenCalled()
      const out = vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('')
      expect(out).toContain('ADD COLUMN "note"')
      expect(out).toContain('no migration files written')
      expect(exitSpy).toHaveBeenCalledWith(0)
      exitSpy.mockRestore()
    })

    it('shows a pending migration generated earlier, with its SQL, and flags it when destructive', async () => {
      // MUTATION: preview only the migration this run would generate. A
      // pending destructive migration is then missing from the dry run, which
      // reports "No new migration" although `migrate` would apply it.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(getMigrationStatus).mockResolvedValue({ applied: [], pending: ['0001_left_behind.sql'] })
      vi.mocked(readFile).mockResolvedValue('ALTER TABLE "t" DROP COLUMN "c";' as never)
      vi.mocked(scanMigrationSql).mockImplementation((ms) => ({
        hasDestructiveOperations: ms.some((m) => m.sql.includes('DROP COLUMN')),
        operations: ms.filter((m) => m.sql.includes('DROP COLUMN')).map((m) => ({ file: m.name, operation: 'DROP COLUMN t.c', pattern: 'DROP_COLUMN' as const })),
      }))

      await expect(runMigrate({ dryRun: true }, makeDeps())).rejects.toThrow('process.exit')

      const out = vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('')
      expect(out).toContain('0001_left_behind.sql')
      expect(out).toContain('DROP COLUMN "c"')
      expect(out).toContain('DROP COLUMN t.c')
      exitSpy.mockRestore()
    })

    it('lists destructive operations without asking to apply them', async () => {
      // MUTATION: run the destructive-change prompt in a dry run too. It then
      // asks "Apply anyway?" for a command that applies nothing.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(previewMigration).mockResolvedValue([{ name: '0002_drop.sql', sql: 'ALTER TABLE "t" DROP COLUMN "c";' }])
      vi.mocked(scanMigrationSql).mockReturnValue({
        hasDestructiveOperations: true,
        operations: [{ file: '0002_drop.sql', operation: 'DROP COLUMN t.c', pattern: 'DROP_COLUMN' }],
      })
      const deps = makeDeps()

      await expect(runMigrate({ dryRun: true }, deps)).rejects.toThrow('process.exit')

      expect(deps.prompt.confirm).not.toHaveBeenCalled()
      const out = vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('')
      expect(out).toContain('DROP COLUMN t.c')
      exitSpy.mockRestore()
    })
  })

  describe('drizzle-kit errors', () => {
    const NEEDS_TERMINAL =
      'MIGRATION_NEEDS_TERMINAL: drizzle-kit needs to ask whether a column or table was renamed, ' +
      'and there is no terminal to ask in. No migration was written.'
    const HINT =
      'If you renamed a field, declare its "column" as the name it had before. Otherwise run ' +
      '`manguito migrate` once in a terminal, against a development database, answer the question, ' +
      'and commit the migration it writes.'

    function stderr(): string {
      return vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join('')
    }

    it('prints the no-terminal error with its fixes and exits 1', async () => {
      // MUTATION: no catch around generateMigration. The coded error then
      // escapes as a stack trace, without the hint.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(generateMigration).mockRejectedValue(new Error(NEEDS_TERMINAL))

      await expect(runMigrate({}, makeDeps())).rejects.toThrow('process.exit')

      expect(exitSpy).toHaveBeenCalledWith(1)
      expect(stderr()).toContain(NEEDS_TERMINAL)
      expect(stderr()).toContain(HINT)
      expect(applyMigrations).not.toHaveBeenCalled()
      exitSpy.mockRestore()
    })

    it('--dry-run prints the same and exits 1', async () => {
      // MUTATION: catch only around generateMigration. --dry-run then crashes
      // with a stack trace instead.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(previewMigration).mockRejectedValue(new Error(NEEDS_TERMINAL))

      await expect(runMigrate({ dryRun: true }, makeDeps())).rejects.toThrow('process.exit')

      expect(exitSpy).toHaveBeenCalledWith(1)
      expect(stderr()).toContain(NEEDS_TERMINAL)
      expect(stderr()).toContain(HINT)
      exitSpy.mockRestore()
    })

    const FAILED =
      'DRIZZLE_KIT_FAILED: drizzle-kit generate reported an error. Its output is above. First error: Error: boom'

    it('prints a drizzle-kit error and exits 1', async () => {
      // MUTATION: catch only MIGRATION_NEEDS_TERMINAL. The error then escapes
      // as a stack trace.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(generateMigration).mockRejectedValue(new Error(FAILED))

      await expect(runMigrate({}, makeDeps())).rejects.toThrow('process.exit')

      expect(exitSpy).toHaveBeenCalledWith(1)
      expect(stderr()).toContain(FAILED)
      // No hint: the rename fixes can't fix this.
      expect(stderr()).not.toContain(HINT)
      expect(applyMigrations).not.toHaveBeenCalled()
      exitSpy.mockRestore()
    })

    it('--dry-run prints a drizzle-kit error and exits 1', async () => {
      // MUTATION: handle it around generateMigration only. --dry-run then
      // crashes with a stack trace.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(previewMigration).mockRejectedValue(new Error(FAILED))

      await expect(runMigrate({ dryRun: true }, makeDeps())).rejects.toThrow('process.exit')

      expect(exitSpy).toHaveBeenCalledWith(1)
      expect(stderr()).toContain(FAILED)
      expect(stderr()).not.toContain(HINT)
      exitSpy.mockRestore()
    })

    it('lets other generate errors propagate', async () => {
      // MUTATION: treat every error as the coded one. Another drizzle-kit
      // failure would then print the rename hint, which can't fix it.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(generateMigration).mockRejectedValue(new Error('drizzle-kit generate exited with status 1'))

      await expect(runMigrate({}, makeDeps())).rejects.toThrow('drizzle-kit generate exited with status 1')

      expect(exitSpy).not.toHaveBeenCalled()
      expect(stderr()).not.toContain(HINT)
      exitSpy.mockRestore()
    })
  })

  describe('buildRunner fails', () => {
    it('stops execution and surfaces the error', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      const deps = makeDeps()
      vi.mocked(deps.needsRebuild).mockResolvedValue(true)
      vi.mocked(deps.buildRunner).mockRejectedValue(new Error('Compilation error'))

      await expect(runMigrate({}, deps)).rejects.toThrow('process.exit')

      expect(generateMigration).not.toHaveBeenCalled()
      expect(applyMigrations).not.toHaveBeenCalled()
      expect(exitSpy).toHaveBeenCalledWith(1)
      exitSpy.mockRestore()
    })
  })

  describe('schema parse failure while seeding', () => {
    it('prints the seeding guided error, exits 1 and does not seed', async () => {
      // MUTATION: the refactored command prints a different heading, or seeds despite the failure.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
      vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [
        { raw: '{}', schema_type: 'content-type' as const, path: 'schemas/post.json' },
      ]})
      vi.mocked(parseSchema).mockReturnValueOnce({ ok: false, errors: [{ file: 'schemas/post.json', message: 'bad' }] } as never)

      await expect(runMigrate({}, makeDeps())).rejects.toThrow('process.exit')

      expect(exitSpy).toHaveBeenCalledWith(1)
      expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Schema errors prevented seeding system tables.'))
      expect(seedSystemTables).not.toHaveBeenCalled()
      exitSpy.mockRestore()
    })
  })
})
