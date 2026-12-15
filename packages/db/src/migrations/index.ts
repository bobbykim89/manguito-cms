import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs/promises'
import { sql } from 'drizzle-orm'
import type { MigrationResult, MigrationStatus } from '@bobbykim/manguito-cms-core'
import { addLinkDedupe } from '../link-tables'
import type { DrizzlePostgresInstance, MigrationRunnerOptions } from '../types'

// drizzle-kit is invoked as a bare command resolved via PATH, but these calls
// run with `cwd` set to the generated config's directory — which has no
// node_modules of its own. Package managers put `node_modules/.bin` on PATH as
// a *relative* entry (`./node_modules/.bin`), which stops resolving once the
// child process's cwd changes. Resolve any relative PATH entries against the
// original working directory (and prepend the project-local bin) so the bare
// `drizzle-kit` command is found regardless of the child's cwd.
function resolvedPathEnv(): NodeJS.ProcessEnv {
  const root = process.cwd()
  const localBin = path.join(root, 'node_modules', '.bin')
  const existing = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .map((entry) => (path.isAbsolute(entry) ? entry : path.resolve(root, entry)))
  return { ...process.env, PATH: [localBin, ...existing].join(path.delimiter) }
}

export const MIGRATION_NEEDS_TERMINAL = 'MIGRATION_NEEDS_TERMINAL'
export const PUSH_NEEDS_TERMINAL = 'PUSH_NEEDS_TERMINAL'

const NEEDS_TERMINAL_MESSAGES = {
  [MIGRATION_NEEDS_TERMINAL]:
    `${MIGRATION_NEEDS_TERMINAL}: drizzle-kit needs to ask whether a column or table was renamed, ` +
    'and there is no terminal to ask in. No migration was written.',
  [PUSH_NEEDS_TERMINAL]:
    // Push also asks before dropping data ("Do you still want to push
    // changes?"), through the same prompt renderer.
    `${PUSH_NEEDS_TERMINAL}: drizzle-kit push needs to ask a question, such as whether a column or ` +
    'table was renamed or whether to drop data, and there is no terminal to ask in. ' +
    'The database was not changed.',
} as const

// drizzle-kit (0.31.10) generate and push catch the errors they hit, print
// them to stderr with console.error and exit 0, so a run that printed one
// failed whatever its exit code.
export const DRIZZLE_KIT_FAILED = 'DRIZZLE_KIT_FAILED'

function drizzleKitFailedMessage(command: string | undefined, firstError: string): string {
  const what =
    command === 'push'
      ? 'drizzle-kit push reported an error, and the database may be partly changed.'
      : `drizzle-kit ${command ?? 'generate'} reported an error.`
  return `${DRIZZLE_KIT_FAILED}: ${what} Its output is above. First error: ${firstError}`
}

// A line console.error prints for an Error: its name ("Error", "TypeError",
// "S3Error", …) followed by ":", whitespace (Node's "Error [ERR_X]: …"), "["
// or the end of the line (an error with no message). An error with no stack
// prints as "[Error: msg]". pg's DatabaseError is named "error", so a push
// statement that fails prints "error: …". Node's own warnings ("(node:123)
// [DEP0040] DeprecationWarning: …") and esbuild's "…/schema.ts:2:49: ERROR:
// …" don't start with one.
const ERROR_LINE = /^\[?(?:[A-Za-z0-9_$]*Error|error)(?:[:\s[\]]|$)/

// Finds the first error line in a stream, holding only the current partial
// line, so a line split across chunks is still found.
function createErrorLineWatch(): { push(chunk: string): void; end(): void; first(): string | undefined } {
  let partial = ''
  let first: string | undefined
  const check = (line: string): void => {
    if (first === undefined && ERROR_LINE.test(line)) first = line.trimEnd()
  }
  return {
    push(chunk) {
      if (first !== undefined) return
      const lines = (partial + chunk).split('\n')
      partial = lines.pop() ?? ''
      lines.forEach(check)
    },
    // The stream closed: its last line may have no newline.
    end() {
      check(partial)
      partial = ''
    },
    first: () => first,
  }
}

// What drizzle-kit (0.31.10) prints when it must ask "rename or create?" and
// can't. It then exits 0 and writes nothing, so its exit code can't be trusted.
export const DRIZZLE_NO_TTY = 'Interactive prompts require a TTY terminal'

// drizzle-kit prompts only when both are terminals (its `render10` checks
// `process.stdin.isTTY` and `process.stdout.isTTY`), so Manguito uses the same test.
export function hasTerminal(stdin: { isTTY?: boolean }, stdout: { isTTY?: boolean }): boolean {
  return stdin.isTTY === true && stdout.isTTY === true
}

// Searches everything pushed so far, so text split across chunks is found.
export function createOutputWatch(needle: string): { push(chunk: string): void; found(): boolean } {
  let seen = ''
  let hit = false
  return {
    push(chunk) {
      if (hit) return
      seen += chunk
      if (seen.includes(needle)) hit = true
      // Keep only the tail that could still start the needle.
      else seen = seen.slice(-(needle.length - 1))
    },
    found: () => hit,
  }
}

// Runs `drizzle-kit <args>` from `cwd`. With a terminal it inherits stdin and
// stdout, so drizzle-kit can ask its questions as before. Without one it can't
// ask: its stdout is piped too, forwarded as it arrives, and watched for the
// no-TTY error, which throws `code`'s message whatever the exit code. Its
// stderr is always piped, forwarded, and watched for an error line, which
// throws DRIZZLE_KIT_FAILED whatever the exit code.
//
// On Windows, node_modules/.bin/drizzle-kit is a .cmd shim, which Node runs
// only through a shell; there the command goes as one string, as execSync
// sent it before. Elsewhere the arguments stay an array, so paths with spaces
// survive.
export function runDrizzleKit(
  args: string[],
  cwd: string,
  code: typeof MIGRATION_NEEDS_TERMINAL | typeof PUSH_NEEDS_TERMINAL,
): Promise<void> {
  const terminal = hasTerminal(process.stdin, process.stdout)
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32'
    const child = spawn(windows ? ['drizzle-kit', ...args].join(' ') : 'drizzle-kit', windows ? [] : args, {
      cwd,
      env: resolvedPathEnv(),
      shell: windows,
      // drizzle-kit's prompts need only stdin and stdout to be a terminal.
      stdio: terminal ? ['inherit', 'inherit', 'pipe'] : ['ignore', 'pipe', 'pipe'],
    })
    // One watch per stream: chunks of the two interleave, so a line split on
    // one stream may have the other's output land between its halves.
    const watches = [createOutputWatch(DRIZZLE_NO_TTY), createOutputWatch(DRIZZLE_NO_TTY)]
    const errorLines = createErrorLineWatch()
    const forward = (
      stream: NodeJS.ReadableStream | null,
      to: NodeJS.WritableStream,
      watchers: Array<{ push(chunk: string): void }>,
    ): void => {
      stream?.setEncoding('utf8')
      stream?.on('data', (chunk: string) => {
        to.write(chunk)
        for (const watcher of watchers) watcher.push(chunk)
      })
    }
    forward(child.stdout, process.stdout, [watches[0]!])
    // Only stderr: drizzle-kit writes its own messages to stdout with
    // console.log, and a table or migration name there can contain "Error".
    forward(child.stderr, process.stderr, [watches[1]!, errorLines])
    child.on('error', reject)
    child.on('close', (status, signal) => {
      errorLines.end()
      const firstError = errorLines.first()
      if (watches.some((w) => w.found())) reject(new Error(NEEDS_TERMINAL_MESSAGES[code]))
      else if (firstError !== undefined) reject(new Error(drizzleKitFailedMessage(args[0], firstError)))
      else if (status !== 0) {
        reject(new Error(`drizzle-kit ${args[0]} exited with ${signal ?? `status ${String(status)}`}`))
      } else resolve()
    })
  })
}

export async function runDevMigration(configPath: string): Promise<void> {
  await runDrizzleKit(['push', `--config=${configPath}`], path.dirname(configPath), PUSH_NEEDS_TERMINAL)
}

// Runs drizzle-kit generate with `configPath`, from `cwd` (where the config's
// relative paths resolve), and returns the .sql files it added to `outFolder`.
async function runGenerate(configPath: string, outFolder: string, cwd: string): Promise<string[]> {
  let beforeFiles: string[] = []
  try {
    const entries = await fs.readdir(outFolder)
    beforeFiles = entries.filter((f) => f.endsWith('.sql'))
  } catch {
    // folder doesn't exist yet — no prior migrations
  }

  await runDrizzleKit(['generate', `--config=${configPath}`], cwd, MIGRATION_NEEDS_TERMINAL)

  let afterFiles: string[] = []
  try {
    const entries = await fs.readdir(outFolder)
    afterFiles = entries.filter((f) => f.endsWith('.sql'))
  } catch {
    // folder still doesn't exist after generate — nothing created
  }

  const beforeSet = new Set(beforeFiles)
  const added = afterFiles.filter((f) => !beforeSet.has(f))

  // drizzle-kit's bare ADD CONSTRAINT UNIQUE fails on a link table that
  // already holds duplicate pairs; rewrite it to remove them first.
  for (const name of added) {
    const file = path.join(outFolder, name)
    const text = await fs.readFile(file, 'utf8')
    const rewritten = addLinkDedupe(text)
    if (rewritten !== text) await fs.writeFile(file, rewritten)
  }
  return added
}

export async function generateMigration(
  configPath: string,
  migrationsFolder: string,
): Promise<string[]> {
  return runGenerate(configPath, migrationsFolder, path.dirname(configPath))
}

// The migration `generateMigration` would write, without writing it. The
// migrations folder is copied into a temporary folder beside the config, and
// drizzle-kit generates there, through a temporary config that imports the
// real one and only changes `out`. The real folder is never written to, so an
// interrupted or failed preview cannot leave anything in it; the temporary
// folder is removed afterwards.
export async function previewMigration(
  configPath: string,
  migrationsFolder: string,
): Promise<Array<{ name: string; sql: string }>> {
  const configDir = path.dirname(configPath)
  const tmp = await fs.mkdtemp(path.join(configDir, '.migration-preview-'))
  try {
    const out = path.join(tmp, 'migrations')
    try {
      await fs.cp(migrationsFolder, out, { recursive: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      // no migrations yet: generate the first one into an empty folder
    }
    const base = `./${path.basename(configPath).replace(/\.[cm]?[jt]s$/, '')}`
    const tmpConfig = path.join(tmp, 'drizzle.config.ts')
    await fs.writeFile(
      tmpConfig,
      [
        `import base from '.${base}'`,
        // Relative to the real config's folder, where drizzle-kit runs.
        `export default { ...base, out: './${path.relative(configDir, out).split(path.sep).join('/')}' }`,
        '',
      ].join('\n'),
    )
    const names = await runGenerate(tmpConfig, out, configDir)
    return await Promise.all(
      names.map(async (name) => ({ name, sql: await fs.readFile(path.join(out, name), 'utf8') })),
    )
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

export async function applyMigrations(
  configPath: string,
  db: DrizzlePostgresInstance,
  options: MigrationRunnerOptions,
): Promise<MigrationResult> {
  const { migrationsTable, migrationsFolder } = options

  // Pre-create the tracking table with a plain nullable `id` (not SERIAL) so
  // drizzle-kit finds it already exists and skips its own CREATE TABLE. A
  // SERIAL column would add a sequence that drizzle-kit push tries to drop
  // (non-fatally, but noisily) since the table is excluded via tablesFilter.
  // The `id` column itself can't be dropped, though — drizzle-orm's migrator
  // runs `select id, hash, created_at from ...` regardless of which tool
  // created the table, so it must exist.
  await db.execute(
    sql.raw(
      `CREATE TABLE IF NOT EXISTS "${migrationsTable}" (id integer, hash text NOT NULL, created_at bigint)`,
    ),
  )
  // Backfill `id` on tables created by older versions of this function
  // (before the `id` column was added to the CREATE statement above).
  await db.execute(
    sql.raw(`ALTER TABLE "${migrationsTable}" ADD COLUMN IF NOT EXISTS id integer`),
  )

  // Reconcile migrations that are pending in the tracking table but already
  // applied in the DB — the typical result of running `manguito dev` (which
  // uses drizzle-kit push and never writes to the tracking table) before
  // `manguito migrate`.  For each pending migration, check whether the first
  // table it creates already exists in Postgres.  If it does, seed the
  // tracking record so drizzle-kit migrate treats it as applied.
  const statusBefore = await getMigrationStatus(db, options)
  if (statusBefore.pending.length > 0) {
    type JournalEntry = { when: number; tag: string }
    let journalEntries: JournalEntry[] = []
    try {
      const journalPath = path.join(migrationsFolder, 'meta', '_journal.json')
      const raw = await fs.readFile(journalPath, 'utf-8')
      journalEntries = (JSON.parse(raw) as { entries: JournalEntry[] }).entries
    } catch { /* no journal — skip reconciliation */ }

    for (const pendingFile of statusBefore.pending) {
      const sqlPath = path.join(migrationsFolder, pendingFile)
      let sqlContent: string
      try {
        sqlContent = await fs.readFile(sqlPath, 'utf-8')
      } catch { continue }

      // Extract the first table name from the migration SQL.
      const tableMatch = sqlContent.match(/CREATE TABLE (?:IF NOT EXISTS )?"([^"]+)"/)
      if (!tableMatch) continue
      const tableName = tableMatch[1]

      const checkResult = await db.execute(
        sql.raw(`SELECT to_regclass('"${tableName}"') AS t`),
      )
      const tableExists = (checkResult.rows[0] as { t: string | null } | undefined)?.t !== null

      if (!tableExists) continue

      // Table already exists — seed the tracking record.
      const entry = journalEntries.find((e) => `${e.tag}.sql` === pendingFile)
      if (!entry) continue
      const hash = crypto.createHash('sha256').update(sqlContent).digest('hex')
      await db.execute(
        sql.raw(
          `INSERT INTO "${migrationsTable}" (hash, created_at) ` +
          `SELECT '${hash}', ${entry.when} ` +
          `WHERE NOT EXISTS (SELECT 1 FROM "${migrationsTable}" WHERE created_at = ${entry.when})`,
        ),
      )
    }
  }

  // After reconciliation, re-check status. If all pending migrations are now
  // marked applied (by the reconciliation above), skip drizzle-kit migrate —
  // there is nothing for it to do and it would fail on "relation already exists".
  const statusAfter = await getMigrationStatus(db, options)
  if (statusAfter.pending.length === 0) {
    return { applied: statusAfter.applied.length, skipped: 0 }
  }

  const result = spawnSync(
    'drizzle-kit',
    ['migrate', `--config=${configPath}`],
    {
      cwd: path.dirname(configPath),
      // inherit lets drizzle-kit write its spinner and errors directly to the
      // terminal in real time — capturing stdout/stderr swallows ANSI overwrites
      // and hides the actual error message.
      stdio: 'inherit',
      env: { ...resolvedPathEnv(), NODE_NO_WARNINGS: '1' },
    },
  )
  if (result.error) {
    throw new Error(`Failed to spawn drizzle-kit: ${result.error.message}`)
  }
  if (result.status !== 0) {
    throw new Error(
      `drizzle-kit migrate exited with status ${String(result.status ?? 1)} — see output above for details`
    )
  }

  const status = await getMigrationStatus(db, options)
  return {
    applied: status.applied.length,
    skipped: 0,
  }
}

export async function getMigrationStatus(
  db: DrizzlePostgresInstance,
  options: MigrationRunnerOptions,
): Promise<MigrationStatus> {
  const { migrationsTable, migrationsFolder } = options

  // drizzle-kit tracks migrations by content hash and a bigint timestamp.
  // The journal maps filenames (via tag + .sql) to the `when` timestamp value
  // that drizzle-kit inserts into the tracking table's `created_at` column.
  type JournalEntry = { when: number; tag: string }
  let journalEntries: JournalEntry[]
  try {
    const journalPath = path.join(migrationsFolder, 'meta', '_journal.json')
    const raw = await fs.readFile(journalPath, 'utf-8')
    const journal = JSON.parse(raw) as { entries: JournalEntry[] }
    journalEntries = journal.entries
  } catch {
    return { applied: [], pending: [] }
  }

  const appliedWhenSet = new Set<number>()
  try {
    const result = await db.execute(
      sql.raw(`SELECT created_at FROM "${migrationsTable}"`),
    )
    for (const row of result.rows) {
      appliedWhenSet.add(Number((row as { created_at: string | number }).created_at))
    }
  } catch {
    // table doesn't exist yet — no migrations applied
  }

  const applied: string[] = []
  const pending: string[] = []
  for (const entry of journalEntries) {
    const filename = `${entry.tag}.sql`
    if (appliedWhenSet.has(entry.when)) {
      applied.push(filename)
    } else {
      pending.push(filename)
    }
  }

  return { applied, pending }
}
