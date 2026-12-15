import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPostgresAdapter, sql } from '@bobbykim/manguito-cms-db'

// Runs the built db package's generateMigration as `manguito migrate` does,
// once without a terminal and once under `script`, which gives it one. The
// db package's own tests run without its build; the cli's run after turbo
// builds its dependencies ("test": { "dependsOn": ["^build"] }).
//
// The project sits under packages/db so its schema.ts resolves drizzle-orm,
// and the runner runs from packages/db so drizzle-kit is on
// node_modules/.bin (resolvedPathEnv prepends it).

const DB_PACKAGE = resolve(__dirname, '..', '..', 'db')
const PROJECT = join(DB_PACKAGE, 'tests', '.tmp-cli-terminal')
const MIGRATIONS = join(PROJECT, 'migrations')

// The push test's own project and database: drizzle-kit push compares the
// whole database with the schema, so it can't share the test database.
const PUSH_PROJECT = join(DB_PACKAGE, 'tests', '.tmp-cli-push-terminal')
const PUSH_DB = 'manguito_test_cli_push_terminal'

function withDatabase(url: string, dbName: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${dbName}`
  return parsed.toString()
}

const DB_URL = process.env['DB_URL'] ?? ''
const PUSH_DB_URL = DB_URL ? withDatabase(DB_URL, PUSH_DB) : ''

// Inline, so no .js file. FN=generate runs generateMigration and prints
// FILES <json>; FN=push runs runDevMigration (manguito dev's push) and prints
// PUSHED. On a throw it prints ERROR <message> and exits 1.
const RUNNER = [
  'const db = await import(process.env.DB_DIST)',
  'try {',
  "  if (process.env.FN === 'preview') {",
  '    const preview = await db.previewMigration(process.env.CONFIG, process.env.OUT)',
  "    console.log('PREVIEW ' + JSON.stringify(preview.map((m) => m.name)))",
  "  } else if (process.env.FN === 'push') {",
  '    await db.runDevMigration(process.env.CONFIG)',
  "    console.log('PUSHED')",
  '  } else {',
  '    const files = await db.generateMigration(process.env.CONFIG, process.env.OUT)',
  "    console.log('FILES ' + JSON.stringify(files))",
  '  }',
  '} catch (err) {',
  "  console.log('ERROR ' + err.message)",
  '  process.exit(1)',
  '}',
].join('\n')

const ENV = {
  ...process.env,
  RUNNER,
  DB_DIST: pathToFileURL(join(DB_PACKAGE, 'dist', 'index.mjs')).href,
  FN: 'generate',
  CONFIG: join(PROJECT, 'drizzle.config.ts'),
  OUT: MIGRATIONS,
}

const PUSH_ENV = { ...ENV, FN: 'push', CONFIG: join(PUSH_PROJECT, 'drizzle.config.ts') }

type Run = { status: number | null; output: string }

// Without a terminal: stdin ignored, output piped, as in CI.
function runPiped(env: NodeJS.ProcessEnv = ENV): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn('node', ['--input-type=module', '-e', RUNNER], {
      cwd: DB_PACKAGE,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.on('error', fail)
    child.on('close', (status) => done({ status, output }))
  })
}

// Under `script`, which runs the command on a pseudo-terminal. Answers
// drizzle-kit's "created or renamed from another column?" with Enter (its
// first option). `-e` passes the command's exit code through.
function runInTerminal(env: NodeJS.ProcessEnv = ENV): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn('script', ['-qec', 'node --input-type=module -e "$RUNNER"', '/dev/null'], {
      cwd: DB_PACKAGE,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let output = ''
    let answered = false
    const read = (chunk: Buffer): void => {
      output += chunk.toString()
      if (!answered && output.includes('created or renamed from another column?')) {
        answered = true
        child.stdin.write('\r')
      }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('error', fail)
    child.on('close', (status) => done({ status, output }))
  })
}

function writeSchema(column: string, project: string = PROJECT): void {
  writeFileSync(
    join(project, 'schema.ts'),
    [
      "import { pgTable, text } from 'drizzle-orm/pg-core'",
      `export const posts = pgTable('posts', { id: text('id').primaryKey(), ${column}: text('${column}') })`,
      '',
    ].join('\n'),
  )
}

function sqlFiles(): string[] {
  return readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
}

// The output for an assertion message, without stack-trace lines: Vitest
// parses file paths in a failure message for source maps, and drizzle-kit's
// bin.cjs makes that parse crash the run.
function shown(run: Run): string {
  return run.output.split('\n').filter((l) => !/^\s+at /.test(l)).join('\n')
}

function filesFrom(run: Run): string[] {
  const line = run.output.split('\n').find((l) => l.startsWith('FILES '))
  if (line === undefined) throw new Error(`no FILES line in:\n${shown(run)}`)
  return JSON.parse(line.slice('FILES '.length)) as string[]
}

async function onDatabase(url: string, statement: string): Promise<Array<Record<string, unknown>>> {
  const db = createPostgresAdapter({ url })
  await db.connect()
  try {
    return (await db.getDb().execute(sql.raw(statement))).rows as Array<Record<string, unknown>>
  } finally {
    await db.disconnect()
  }
}

async function postsColumns(): Promise<string[]> {
  const rows = await onDatabase(
    PUSH_DB_URL,
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'posts' ORDER BY column_name",
  )
  return rows.map((row) => String(row['column_name']))
}

beforeAll(() => {
  rmSync(PROJECT, { recursive: true, force: true })
  mkdirSync(PROJECT, { recursive: true })
  writeFileSync(
    join(PROJECT, 'drizzle.config.ts'),
    "export default { dialect: 'postgresql', schema: './schema.ts', out: './migrations' }\n",
  )
})

afterAll(() => {
  rmSync(PROJECT, { recursive: true, force: true })
})

// `script` here is util-linux's (CI runs on ubuntu-latest); BSD script takes
// other flags.
describe.skipIf(process.platform !== 'linux')('drizzle-kit generate, with and without a terminal', () => {
  it('a rename stops without a terminal, is answered in one, and then passes without one', async () => {
    // MUTATIONS: always pipe drizzle-kit's output (step 3 then fails with
    // MIGRATION_NEEDS_TERMINAL: a terminal user could no longer answer), or
    // drop the detection (step 2 then exits 0, the silent no-op).
    writeSchema('title')
    const first = await runPiped()
    expect(first.status, shown(first)).toBe(0)
    expect(filesFrom(first)).toHaveLength(1)

    writeSchema('headline')
    const before = sqlFiles()
    const stopped = await runPiped()
    expect(stopped.status, shown(stopped)).toBe(1)
    expect(stopped.output).toContain('ERROR MIGRATION_NEEDS_TERMINAL: ')
    expect(sqlFiles()).toEqual(before)

    const answered = await runInTerminal()
    expect(answered.status, shown(answered)).toBe(0)
    expect(filesFrom(answered)).toHaveLength(1)
    expect(sqlFiles()).toHaveLength(before.length + 1)

    const clean = await runPiped()
    expect(clean.status, shown(clean)).toBe(0)
    expect(filesFrom(clean)).toEqual([])

    // The same committed answer clears `migrate --dry-run` (previewMigration).
    // MUTATION: preview into an empty folder instead of a copy of migrations/.
    // drizzle-kit then diffs against nothing, asks again, and the dry run
    // still stops, so the hint's fix wouldn't clear it.
    const preview = await runPiped({ ...ENV, FN: 'preview' })
    expect(preview.status, shown(preview)).toBe(0)
    expect(preview.output).toContain('PREVIEW []')
  }, 60_000)

  it("a schema that doesn't compile stops the run, with and without a terminal", async () => {
    // drizzle-kit prints "Error: Transform failed …" to stderr and exits 0.
    // MUTATION: inherit stderr when there is a terminal. The terminal run
    // then prints drizzle-kit's error, exits 0 and shows FILES [].
    writeFileSync(
      join(PROJECT, 'schema.ts'),
      "import { pgTable, text } from 'drizzle-orm/pg-core'\nexport const posts = pgTable('posts', { id: text( })\n",
    )

    try {
      const inTerminal = await runInTerminal()
      expect(inTerminal.status, shown(inTerminal)).toBe(1)
      expect(inTerminal.output).toContain('ERROR DRIZZLE_KIT_FAILED: ')

      const piped = await runPiped()
      expect(piped.status, shown(piped)).toBe(1)
      expect(piped.output).toContain('ERROR DRIZZLE_KIT_FAILED: ')
    } finally {
      writeSchema('headline') // the state the test above left
    }
  }, 60_000)

  describe('drizzle-kit push (manguito dev)', () => {
    const ADMIN_URL = DB_URL ? withDatabase(DB_URL, 'postgres') : ''

    beforeAll(async () => {
      if (!DB_URL) throw new Error('DB_URL must be set in .env.test')
      await onDatabase(ADMIN_URL, `DROP DATABASE IF EXISTS ${PUSH_DB} WITH (FORCE)`)
      await onDatabase(ADMIN_URL, `CREATE DATABASE ${PUSH_DB}`)
      rmSync(PUSH_PROJECT, { recursive: true, force: true })
      mkdirSync(PUSH_PROJECT, { recursive: true })
      writeFileSync(
        join(PUSH_PROJECT, 'drizzle.config.ts'),
        `export default { dialect: 'postgresql', schema: './schema.ts', dbCredentials: { url: ${JSON.stringify(PUSH_DB_URL)} } }\n`,
      )
    })

    afterAll(async () => {
      rmSync(PUSH_PROJECT, { recursive: true, force: true })
      if (ADMIN_URL) await onDatabase(ADMIN_URL, `DROP DATABASE IF EXISTS ${PUSH_DB} WITH (FORCE)`)
    })

    it('a rename stops without a terminal, and `manguito dev` in a terminal can answer it', async () => {
      // The dev hint's fix: "Run `manguito dev` in a terminal."
      // MUTATION: always pipe drizzle-kit's output. Step 3 then fails with
      // PUSH_NEEDS_TERMINAL, so the hint's fix wouldn't clear the error.
      writeSchema('title', PUSH_PROJECT)
      const first = await runPiped(PUSH_ENV)
      expect(first.status, shown(first)).toBe(0)
      expect(await postsColumns()).toEqual(['id', 'title'])

      writeSchema('headline', PUSH_PROJECT)
      const stopped = await runPiped(PUSH_ENV)
      expect(stopped.status, shown(stopped)).toBe(1)
      expect(stopped.output).toContain('ERROR PUSH_NEEDS_TERMINAL: ')
      expect(await postsColumns()).toEqual(['id', 'title'])

      const answered = await runInTerminal(PUSH_ENV)
      expect(answered.status, shown(answered)).toBe(0)
      expect(answered.output).toContain('PUSHED')
      expect(await postsColumns()).toContain('headline')

      const clean = await runPiped(PUSH_ENV)
      expect(clean.status, shown(clean)).toBe(0)
    }, 60_000)
  })
})
