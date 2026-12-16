// manguito dev — start dev server with schema watching and Vite admin panel
import { createServer as createHttpServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { resolve, join, dirname, extname } from 'node:path'
import { mkdir, writeFile, watch, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { Command } from 'commander'
import { sql } from '@bobbykim/manguito-cms-db'
import { createServer as createViteServer, searchForWorkspaceRoot } from 'vite'
import {
  runDevMigration,
  ensureLinkConstraints,
  seedSystemTables,
  generateSchemaFile,
  createPostgresAdapter,
  PUSH_NEEDS_TERMINAL,
  DRIZZLE_KIT_FAILED,
} from '@bobbykim/manguito-cms-db'
import { createCmsApp, normalizePrefix, normalizeAdminPrefix } from '@bobbykim/manguito-cms-api'
import type { ResolverMap } from '@bobbykim/manguito-cms-api'
import {
  findSchemaDeprecations,
  hashPassword,
  type SchemaRegistry,
  type Result,
} from '@bobbykim/manguito-cms-core'
import { generateDrizzleConfig } from '../codegen/drizzle-config.js'
import { generateSchemaRegistry } from '../codegen/registry.js'
import { generateForms } from '../codegen/forms.js'
import { generateNav } from '../codegen/nav.js'
import { reduceVersionModel } from '../codegen/version-model.js'
import { writeManguitoEnv } from '../utils/manguito-env-file.js'
import { loadEnvFile } from '../utils/env.js'
import { loadProjectVersionModel } from '../utils/project-version-model.js'
import { isBackendPath } from '@bobbykim/manguito-cms-api/runtime'
import { resolveConfig } from '../utils/config.js'
import { resolveSchemaConfig } from '../utils/schema-config.js'
import { checkRegistry } from '../utils/schema-checks.js'
import { parseProjectSchemas } from '../utils/registry.js'
import { connectDb } from '../utils/db.js'
import { printGuidedError, printSuccess, printValidationErrors, printSchemaDeprecations } from '../utils/error.js'
import { createPromptAdapter } from '../utils/prompt.js'
import { loadProgrammaticResolvers } from '../utils/programmatic-loader.js'
import { isResolverFile } from '../utils/resolver-files.js'
import { createReloadQueue } from '../utils/reload-queue.js'
import { promptNewAdminEmail } from '../utils/admin-email.js'

type HonoFetch = (request: Request) => Response | Promise<Response>

const UPLOAD_MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  pdf: 'application/pdf',
}

const PUSH_NEEDS_TERMINAL_HINT = 'Run `manguito dev` in a terminal.'

export function registerDev(program: Command): void {
  program
    .command('dev')
    .description('Start dev server with file watching and auto-migration')
    .option('--env <path>', 'path to .env file to load')
    .action(async (options: { env?: string }) => {
      await runDev(options, { cwd: process.cwd() })
    })
}

export async function runDev(
  options: { env?: string },
  deps: { cwd: string },
): Promise<void> {
  const { cwd } = deps
  const prompt = createPromptAdapter()

  process.stdout.write('\nManguito CMS — Dev Server\n\n')

  // 1. Load env
  loadEnvFile(options.env)

  // 2. Resolve config
  const config = await resolveConfig(cwd)
  printSuccess('Config loaded')

  // 3. Connect DB — exits on failure via connectDb
  const db = await connectDb(config)
  printSuccess('Database connected')

  // Prepare .manguito/ directory and drizzle artifacts (needed before push)
  const manguitoDir = resolve(cwd, '.manguito')
  await mkdir(manguitoDir, { recursive: true })
  const drizzleConfigPath = resolve(manguitoDir, 'drizzle.config.ts')

  // 4. Parse schemas and always push schema to DB (idempotent — creates tables on
  //    first run, adds missing columns on subsequent runs when schema evolves).
  const needsSeed = !(await db.tableExists('users'))
  // The whole schema is validated before anything below writes: the
  // migration, seeding and codegen all assume it is valid.
  const loaded = loadValidatedSchema(cwd, config)
  if (!loaded.ok) {
    printValidationErrors(loaded.errors, 'Schema errors', 'manguito validate')
    process.exit(1)
  }
  const { registry, versionModel } = loaded.value

  await generateDrizzleConfig(config, manguitoDir)
  await writeFile(join(manguitoDir, 'schema.ts'), generateSchemaFile(registry), 'utf8')
  await addLinkConstraints(db.getDb(), registry)
  try {
    await runDevMigration(drizzleConfigPath)
  } catch (err) {
    // drizzle-kit push needed to ask and had no terminal. A reload keeps its
    // own catch (onSchemaFileChange), which reports it and keeps serving.
    if (err instanceof Error && err.message.startsWith(`${PUSH_NEEDS_TERMINAL}: `)) {
      printGuidedError(err.message, PUSH_NEEDS_TERMINAL_HINT)
      process.exit(1)
    }
    // drizzle-kit printed an error and exited 0; its output is above.
    if (err instanceof Error && err.message.startsWith(`${DRIZZLE_KIT_FAILED}: `)) {
      printGuidedError(err.message)
      process.exit(1)
    }
    throw err
  }
  printSuccess(needsSeed ? 'Schema tables created' : 'Schema tables up to date')

  if (needsSeed) {
    await seedSystemTables(db.getDb(), registry)
    printSuccess('System tables seeded')
  }

  // 5. Check if any admin user exists — prompt on first run
  const adminCountResult = await db.getDb().execute(sql`
    SELECT COUNT(*)::int AS count
    FROM users
    JOIN roles ON users.role_id = roles.id
    WHERE roles.hierarchy_level = (SELECT MIN(hierarchy_level) FROM roles)
  `)
  const adminRow = adminCountResult.rows[0]
  const adminCount = adminRow !== undefined ? Number((adminRow as { count: string | number }).count) : 0

  if (adminCount === 0) {
    process.stdout.write('\nNo admin account found.\n')

    const email = await promptNewAdminEmail(prompt, db)
    const password = await prompt.password('Admin password:')
    const hash = await hashPassword(password)

    const roleResult = await db.getDb().execute(sql`
      SELECT id FROM roles ORDER BY hierarchy_level ASC LIMIT 1
    `)
    const roleRow = roleResult.rows[0]
    if (roleRow === undefined) {
      printGuidedError('No roles found in database. Run `manguito migrate` to seed roles.')
      process.exit(1)
    }
    const roleId = (roleRow as { id: string }).id
    const userId = crypto.randomUUID()

    await db.getDb().execute(sql`
      INSERT INTO users (id, email, password_hash, role_id, token_version, must_change_password)
      VALUES (${userId}, ${email}, ${hash}, ${roleId}, 0, false)
    `)
    process.stdout.write('\n')
    printSuccess('Admin account created')
  }

  // 6. Write the remaining .manguito/ artifacts for the validated registry
  const contentCount = Object.keys(registry.content_types).length
  const paragraphCount = Object.keys(registry.paragraph_types).length
  const taxonomyCount = Object.keys(registry.taxonomy_types).length
  printSuccess(
    `Schema parsed (${contentCount} content types, ${paragraphCount} paragraph types, ${taxonomyCount} taxonomy types)`,
  )

  // 7. Write .manguito/ artifacts (drizzle config and schema.ts already written above)
  await generateSchemaRegistry(registry, manguitoDir)
  await generateForms(registry, join(manguitoDir, 'forms'))
  await generateNav(registry, manguitoDir)
  if (await writeManguitoEnv(cwd, registry)) printSuccess('Updated src/manguito-env.d.ts')

  // 8. Create Hono app via createCmsApp
  const resolverMap = await loadProgrammaticResolvers(cwd, config.programmatic.dir)
  // The prefixes the server serves, as the api normalizes them. The admin API
  // lives at <adminPrefix>/api (#171).
  const apiPrefix = normalizePrefix(config.api.prefix)
  const adminPrefix = normalizeAdminPrefix(config.admin.prefix)

  const adapter = createCmsApp({
    name: config.name,
    registry,
    db: db.getDb(),
    storage: config.storage,
    resolvers: resolverMap,
    versions: versionModel,
    ...(config.api.prefix ? { prefix: config.api.prefix } : {}),
    adminPrefix: config.admin.prefix,
    ...(config.api.media?.max_file_size ? { media: { max_file_size: config.api.media.max_file_size } } : {}),
    ...(config.api.rateLimit ? { rateLimit: config.api.rateLimit } : {}),
    ...(config.api.graphql ? { graphql: config.api.graphql } : {}),
    ...(config.server.cors ? { cors: config.server.cors } : {}),
  })

  // Hot-swappable fetch handler — mutated by onSchemaFileChange
  let honoFetch: HonoFetch = (req) => adapter.app.fetch(req)

  // 9. Mount Vite dev server as Hono middleware for admin routes
  const vite = await createViteServer({
    root: resolveAdminRoot(cwd),
    server: {
      middlewareMode: true,
      // The admin package (Vite root) lives deep in node_modules/.pnpm, so Vite's
      // default file-serving allow list does not cover sibling deps like the
      // @fontsource font files. Allow the project root (covers cwd/node_modules
      // in installed projects) and the workspace root (covers hoisted deps +
      // packages/admin in the monorepo).
      fs: { allow: [searchForWorkspaceRoot(cwd), cwd] },
    },
    appType: 'spa',
    // As `manguito build` does: the SPA composes every route and admin API call
    // from these, so they must match what the server serves.
    define: {
      __ADMIN_PREFIX__: JSON.stringify(adminPrefix),
      __API_PREFIX__: JSON.stringify(apiPrefix),
    },
    logLevel: 'warn',
  })

  // 10. Start Hono + Vite HTTP server
  const port = Number(process.env['PORT'] ?? 3000)

  const httpServer = createHttpServer(async (req, res) => {
    try {
      const url = req.url ?? '/'
      // Backend routes → Hono (public API, admin API, and the GraphQL endpoint,
      // which is mounted at an absolute path outside the /api prefix).
      // Everything else falls through to Vite. The built server routes with
      // the same predicate.
      if (isBackendPath(url, { apiPrefix, adminPrefix })) {
        await bridgeToHono(req, res, honoFetch)
        return
      }
      // Static uploads → serve files written by the local storage adapter
      if (url.startsWith('/uploads/')) {
        const relativePath = (url.slice('/uploads/'.length).split('?')[0] ?? '').replace(/\.\./g, '')
        const uploadsDir = resolve(cwd, 'uploads')
        const filePath = resolve(uploadsDir, relativePath)
        if (!filePath.startsWith(uploadsDir + '/') && filePath !== uploadsDir) {
          res.statusCode = 403
          res.end('Forbidden')
          return
        }
        try {
          const data = await readFile(filePath)
          const ext = extname(filePath).slice(1).toLowerCase()
          const mime = UPLOAD_MIME_MAP[ext] ?? 'application/octet-stream'
          res.setHeader('Content-Type', mime)
          // User-uploaded content served same-origin: block MIME-sniffing and
          // force unknown types to download rather than render inline.
          res.setHeader('X-Content-Type-Options', 'nosniff')
          if (mime === 'application/octet-stream') res.setHeader('Content-Disposition', 'attachment')
          res.end(data)
        } catch {
          res.statusCode = 404
          res.end('Not found')
        }
        return
      }
      // Admin panel and all other routes → Vite
      const viteHandler = vite.middlewares as (
        req: IncomingMessage,
        res: ServerResponse,
        next: (err?: unknown) => void,
      ) => void
      viteHandler(req, res, (err) => {
        if (err) {
          res.statusCode = 500
          res.end(String(err))
          return
        }
        res.statusCode = 404
        res.end('Not found')
      })
    } catch (err) {
      res.statusCode = 500
      res.end('Internal Server Error')
      process.stderr.write(`Dev server error: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  })

  httpServer.listen(port, () => {
    printSuccess(`Dev server running at http://localhost:${port}`)
    printSuccess(`Admin panel at http://localhost:${port}${adminPrefix}`)
  })

  // 11. Start fs.watch on schemas/ directory
  const schemasDir = resolve(cwd, config.schema.base_path)

  // One queue for both watchers: reloads never overlap, and a burst of saves
  // collapses into at most one more reload.
  const reload = createReloadQueue(() =>
    reloadSafely({
      cwd,
      config,
      manguitoDir,
      drizzleConfigPath,
      db,
      updateFetch: (fetch) => {
        honoFetch = fetch
      },
      getResolvers: () => loadProgrammaticResolvers(cwd, config.programmatic.dir),
    }),
  )

  const watcher = watch(schemasDir, { recursive: true })
  void (async () => {
    for await (const event of watcher) {
      // 12. On schema file change: incremental re-parse + hot-swap
      if (event.filename && /\.(json|ya?ml)$/.test(event.filename)) void reload()
    }
  })()

  // 11b. Start a second fs.watch on the programmatic resolvers directory (if it
  // exists) — resolver file edits should hot-swap the app the same way schema
  // edits do. Re-running onSchemaFileChange for a resolver-only edit is cheap
  // (schema re-parse is idempotent) and it re-loads resolvers via getResolvers.
  const programmaticDir = resolve(cwd, config.programmatic.dir)
  if (existsSync(programmaticDir)) {
    const progWatcher = watch(programmaticDir, { recursive: true })
    void (async () => {
      for await (const event of progWatcher) {
        if (event.filename && isResolverFile(event.filename)) void reload()
      }
    })()
  }
}

// ─── Schema file change handler ───────────────────────────────────────────────

type OnSchemaFileChangeArgs = {
  cwd: string
  config: Awaited<ReturnType<typeof resolveConfig>>
  manguitoDir: string
  drizzleConfigPath: string
  db: ReturnType<typeof createPostgresAdapter>
  updateFetch: (fetch: HonoFetch) => void
  getResolvers: () => Promise<ResolverMap>
}

// A reload must never end the watch loop or the process: whatever it throws
// (a resolver file that fails to import, a write error) is reported, and dev
// keeps serving the previous app, since updateFetch was not reached.
async function reloadSafely(args: OnSchemaFileChangeArgs): Promise<void> {
  try {
    await onSchemaFileChange(args)
  } catch (err) {
    process.stderr.write(
      `⚠ Reload failed: ${err instanceof Error ? err.message : String(err)}\n⚠ Still serving the previous version.\n`,
    )
  }
}

async function onSchemaFileChange(args: OnSchemaFileChangeArgs): Promise<void> {
  const { cwd, config, manguitoDir, drizzleConfigPath, db, updateFetch, getResolvers } = args

  // Every check runs before anything is regenerated. An edited schema that
  // fails one is mid-flight, not a reason to stop the watch process: report
  // it and return, so the .manguito artifacts and the served app both stay at
  // the last good schema.
  const loaded = loadValidatedSchema(cwd, config)
  if (!loaded.ok) {
    printValidationErrors(loaded.errors, 'Schema errors', 'manguito validate')
    process.stderr.write('⚠ Changes not applied.\n')
    return
  }
  const { registry, versionModel } = loaded.value

  // Regenerate .manguito/ artifacts for the updated schema
  await generateDrizzleConfig(config, manguitoDir)
  await writeFile(join(manguitoDir, 'schema.ts'), generateSchemaFile(registry), 'utf8')
  await generateSchemaRegistry(registry, manguitoDir)
  await generateForms(registry, join(manguitoDir, 'forms'))
  await generateNav(registry, manguitoDir)
  if (await writeManguitoEnv(cwd, registry)) printSuccess('Updated src/manguito-env.d.ts')

  // Push schema changes to DB. This comes after the regeneration because the
  // push reads the new schema.ts, so a failed push leaves the artifacts ahead
  // of the served app.
  try {
    await addLinkConstraints(db.getDb(), registry)
  } catch (err) {
    process.stderr.write(`⚠ Adding link constraints failed: ${err instanceof Error ? err.message : String(err)}\n`)
    return
  }
  try {
    await runDevMigration(drizzleConfigPath)
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(`${PUSH_NEEDS_TERMINAL}: `)) {
      printGuidedError(err.message, PUSH_NEEDS_TERMINAL_HINT)
    } else if (err instanceof Error && err.message.startsWith(`${DRIZZLE_KIT_FAILED}: `)) {
      printGuidedError(err.message)
    } else {
      process.stderr.write(`⚠ drizzle-kit push failed: ${err instanceof Error ? err.message : String(err)}\n`)
    }
    return
  }

  // Hot-swap Hono app with updated registry (and freshly reloaded resolvers)
  const resolverMap = await getResolvers()
  const newAdapter = createCmsApp({
    name: config.name,
    registry,
    db: db.getDb(),
    storage: config.storage,
    resolvers: resolverMap,
    versions: versionModel,
    ...(config.api.prefix ? { prefix: config.api.prefix } : {}),
    adminPrefix: config.admin.prefix,
    ...(config.api.media?.max_file_size ? { media: { max_file_size: config.api.media.max_file_size } } : {}),
    ...(config.api.rateLimit ? { rateLimit: config.api.rateLimit } : {}),
    ...(config.api.graphql ? { graphql: config.api.graphql } : {}),
    ...(config.server.cors ? { cors: config.server.cors } : {}),
  })
  updateFetch((req) => newAdapter.app.fetch(req))

  printSuccess('Schema updated')
}

// Dedupes link rows and adds each link table's unique constraint before a
// push, so drizzle-kit never stops at its truncate prompt on a table holding
// duplicates.
async function addLinkConstraints(
  database: ReturnType<ReturnType<typeof createPostgresAdapter>['getDb']>,
  registry: SchemaRegistry,
): Promise<void> {
  const results = await ensureLinkConstraints(database, registry)
  for (const { table, removed } of results) {
    if (removed > 0) printSuccess(`Removed ${removed} duplicate links from ${table}`)
  }
}

// ─── Schema loading ───────────────────────────────────────────────────────────

type ValidatedSchema = { registry: SchemaRegistry; versionModel: ReturnType<typeof reduceVersionModel> }

// Everything a schema must pass before dev writes or serves it: every file
// parses, references across schemas hold, and the version model is valid.
// Startup and every reload run this one sequence, so they cannot drift apart.
// The caller decides what a failure means: startup exits, a reload keeps the
// last good schema. Deprecations print only for a schema that passed.
function loadValidatedSchema(
  cwd: string,
  config: Awaited<ReturnType<typeof resolveConfig>>,
): Result<ValidatedSchema> {
  const parsed = parseProjectSchemas(cwd, config)
  if (!parsed.ok) return parsed
  const registry = parsed.value

  const crossRefErrors = checkRegistry(registry, config.api.media?.max_file_size)
  if (crossRefErrors.length > 0) return { ok: false, errors: crossRefErrors }

  // The same pair `manguito build` bakes (snapshots, then the model), so dev
  // serves the versioned routes a build would. Recomputed on every reload: an
  // edit can add a tombstone or a `column` declaration.
  const versions = loadProjectVersionModel(resolveSchemaConfig(cwd, config), registry)
  if (!versions.ok) return { ok: false, errors: versions.errors }

  printSchemaDeprecations(findSchemaDeprecations(registry))
  return { ok: true, value: { registry, versionModel: reduceVersionModel(versions.value.model) } }
}

// ─── Admin root resolver ──────────────────────────────────────────────────────

// Resolves the admin package's source directory from the project being served.
// Uses package.json resolution (exported via ./package.json) so it works both
// in pnpm workspaces (symlinked) and real installs.
function resolveAdminRoot(cwd: string): string {
  const cwdRequire = createRequire(join(cwd, 'package.json'))
  const adminPkgJson = cwdRequire.resolve('@bobbykim/manguito-cms-admin/package.json')
  return dirname(adminPkgJson)
}

// ─── Node.js → Hono bridge ────────────────────────────────────────────────────

async function bridgeToHono(
  req: IncomingMessage,
  res: ServerResponse,
  honoFetch: HonoFetch,
): Promise<void> {
  const host = req.headers.host ?? 'localhost'
  const url = new URL(req.url ?? '/', `http://${host}`)

  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') {
      headers.set(key, value)
    } else if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v)
    }
  }

  const method = req.method ?? 'GET'
  const hasBody = !['GET', 'HEAD'].includes(method)
  let body: Buffer | undefined
  if (hasBody) {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
  }

  const webReq = new Request(url, {
    method,
    headers,
    ...(body !== undefined && body.length > 0 ? { body } : {}),
  })

  const webRes = await Promise.resolve(honoFetch(webReq))

  res.statusCode = webRes.status
  const setCookieValues: string[] = []
  for (const [key, val] of webRes.headers.entries()) {
    if (key.toLowerCase() === 'set-cookie') {
      setCookieValues.push(val)
    } else {
      res.setHeader(key, val)
    }
  }
  if (setCookieValues.length > 0) {
    res.setHeader('Set-Cookie', setCookieValues)
  }
  res.end(Buffer.from(await webRes.arrayBuffer()))
}
