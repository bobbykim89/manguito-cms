import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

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

// Inline, so no .js file: prints FILES <json>, or ERROR <message> and exits 1.
const RUNNER = [
  'const { generateMigration } = await import(process.env.DB_DIST)',
  'try {',
  '  const files = await generateMigration(process.env.CONFIG, process.env.OUT)',
  "  console.log('FILES ' + JSON.stringify(files))",
  '} catch (err) {',
  "  console.log('ERROR ' + err.message)",
  '  process.exit(1)',
  '}',
].join('\n')

const ENV = {
  ...process.env,
  RUNNER,
  DB_DIST: pathToFileURL(join(DB_PACKAGE, 'dist', 'index.mjs')).href,
  CONFIG: join(PROJECT, 'drizzle.config.ts'),
  OUT: MIGRATIONS,
}

type Run = { status: number | null; output: string }

// Without a terminal: stdin ignored, output piped, as in CI.
function runPiped(): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn('node', ['--input-type=module', '-e', RUNNER], {
      cwd: DB_PACKAGE,
      env: ENV,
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
function runInTerminal(): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn('script', ['-qec', 'node --input-type=module -e "$RUNNER"', '/dev/null'], {
      cwd: DB_PACKAGE,
      env: ENV,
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

function writeSchema(column: string): void {
  writeFileSync(
    join(PROJECT, 'schema.ts'),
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
  }, 60_000)
})
