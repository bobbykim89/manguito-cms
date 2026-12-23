import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../src/utils/env.js', () => ({ loadEnvFile: vi.fn() }))
vi.mock('../src/utils/config.js', () => ({ resolveConfig: vi.fn() }))
vi.mock('../src/utils/db.js', () => ({ connectDb: vi.fn() }))
vi.mock('../src/utils/prompt.js', () => ({ createPromptAdapter: vi.fn() }))
vi.mock('@bobbykim/manguito-cms-db', () => ({
  sql: vi.fn(),
  runDevMigration: vi.fn().mockResolvedValue(undefined),
  ensureLinkConstraints: vi.fn().mockResolvedValue([]),
  findConstraintNameCollisions: vi.fn().mockReturnValue([]),
  seedSystemTables: vi.fn().mockResolvedValue({
    roles: { inserted: 0, updated: 0, deleted: 0 },
    base_paths: { inserted: 0, updated: 0, deleted: 0 },
  }),
  generateSchemaFile: vi.fn().mockReturnValue('// generated'),
  createPostgresAdapter: vi.fn(),
  MIGRATION_NEEDS_TERMINAL: 'MIGRATION_NEEDS_TERMINAL',
  PUSH_NEEDS_TERMINAL: 'PUSH_NEEDS_TERMINAL',
  DRIZZLE_KIT_FAILED: 'DRIZZLE_KIT_FAILED',
}))
vi.mock('@bobbykim/manguito-cms-api', async (importOriginal) => {
  const { normalizePrefix, normalizeAdminPrefix } = await importOriginal<typeof import('@bobbykim/manguito-cms-api')>()
  return {
    createCmsApp: vi.fn().mockReturnValue({ app: { fetch: vi.fn() } }),
    normalizePrefix,
    normalizeAdminPrefix,
  }
})
vi.mock('@bobbykim/manguito-cms-core', async (importOriginal) => {
  const { normalizeEmail, isValidEmail } = await importOriginal<typeof import('@bobbykim/manguito-cms-core')>()
  return {
    normalizeEmail,
    isValidEmail,
    walkSchemaDirectory: vi.fn().mockReturnValue({ ok: true, value: [] }),
    parseSchema: vi.fn(),
    parseRoles: vi.fn().mockReturnValue({ ok: true, value: [] }),
    parseRoutes: vi.fn().mockReturnValue({ ok: true, value: [] }),
    buildSchemaRegistry: vi.fn().mockReturnValue({ content_types: {}, paragraph_types: {}, taxonomy_types: {} }),
    loadSchemaFile: vi.fn().mockReturnValue({ ok: true, value: '{}' }),
    hashPassword: vi.fn().mockResolvedValue('hashed-pw'),
    loadVersionSnapshots: vi.fn().mockReturnValue({ ok: true, value: [] }),
    findSchemaDeprecations: vi.fn().mockReturnValue([]),
    validateCrossReferences: vi.fn().mockReturnValue([]),
    computeVersionModel: vi.fn().mockReturnValue({
      ok: true,
      value: { current: 'v1', live: ['v1'], union: {}, projections: {} },
    }),
  }
})
vi.mock('../src/codegen/drizzle-config.js', () => ({ generateDrizzleConfig: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/codegen/registry.js', () => ({ generateSchemaRegistry: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/codegen/forms.js', () => ({ generateForms: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/codegen/nav.js', () => ({ generateNav: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../src/utils/manguito-env-file.js', () => ({ writeManguitoEnv: vi.fn().mockResolvedValue(false) }))
vi.mock('../src/codegen/version-model.js', () => ({
  reduceVersionModel: vi.fn((model: { current: string; live: string[]; projections: unknown }) => ({
    current: model.current,
    live: model.live,
    projections: model.projections,
  })),
}))
vi.mock('../src/utils/schema-config.js', () => ({
  resolveSchemaConfig: vi.fn().mockReturnValue({ base_path: '/fake/schemas', folders: {} }),
}))
vi.mock('vite', () => ({
  createServer: vi.fn().mockResolvedValue({ middlewares: vi.fn() }),
  searchForWorkspaceRoot: vi.fn((cwd: string) => cwd),
}))
vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>()
  return { ...actual, createServer: vi.fn().mockReturnValue({ listen: vi.fn() }) }
})
vi.mock('../src/utils/programmatic-loader.js', () => ({
  loadProgrammaticResolvers: vi.fn().mockResolvedValue(new Map()),
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: vi.fn(actual.existsSync) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    mkdir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    watch: vi.fn().mockReturnValue({
      [Symbol.asyncIterator]() {
        return { next: async () => ({ done: true as const, value: undefined }) }
      },
    }),
  }
})

import { runDev } from '../src/commands/dev.js'
import { connectDb } from '../src/utils/db.js'
import { resolveConfig } from '../src/utils/config.js'
import { createPromptAdapter } from '../src/utils/prompt.js'
import {
  walkSchemaDirectory,
  parseRoles,
  parseRoutes,
  buildSchemaRegistry,
  loadSchemaFile,
  loadVersionSnapshots,
  computeVersionModel,
  findSchemaDeprecations,
  validateCrossReferences,
} from '@bobbykim/manguito-cms-core'
import { createCmsApp } from '@bobbykim/manguito-cms-api'
import { runDevMigration, ensureLinkConstraints, findConstraintNameCollisions } from '@bobbykim/manguito-cms-db'
import { createServer as createViteServer } from 'vite'
import { createServer as httpCreateServer } from 'node:http'
import { generateDrizzleConfig } from '../src/codegen/drizzle-config.js'
import { generateSchemaRegistry } from '../src/codegen/registry.js'
import { generateForms } from '../src/codegen/forms.js'
import { generateNav } from '../src/codegen/nav.js'
import { writeManguitoEnv } from '../src/utils/manguito-env-file.js'
import { reduceVersionModel } from '../src/codegen/version-model.js'
import { resolveSchemaConfig } from '../src/utils/schema-config.js'
import { watch as fsWatch, writeFile } from 'node:fs/promises'
import { loadProgrammaticResolvers } from '../src/utils/programmatic-loader.js'
import { existsSync } from 'node:fs'

const FAKE_CWD = '/fake/project'
const MOCK_CONFIG = {
  schema: { base_path: 'schemas', dir: '/fake/schemas' },
  migrations: undefined,
  db: {},
  storage: { type: 'local' },
  server: {},
  api: { prefix: '/api' },
  admin: { prefix: '/admin' },
  programmatic: { dir: './src/programmatic' },
}

function makeDb(executeResponses: Array<{ rows: unknown[] }> = [], tableExists = true) {
  const execute = vi.fn()
  for (const response of executeResponses) {
    execute.mockResolvedValueOnce(response)
  }
  execute.mockResolvedValue({ rows: [] })
  return {
    isConnected: vi.fn().mockReturnValue(true),
    tableExists: vi.fn().mockResolvedValue(tableExists),
    connect: vi.fn().mockResolvedValue(undefined),
    getDb: vi.fn().mockReturnValue({ execute }),
    _execute: execute,
  }
}

const mockPrompt = {
  input: vi.fn().mockResolvedValue('admin@example.com'),
  password: vi.fn().mockResolvedValue('Password1!'),
  confirm: vi.fn().mockResolvedValue(true),
  select: vi.fn().mockResolvedValue(''),
}

// The schema watcher yields one schema-file edit, then ends: drives dev's
// reload path (onSchemaFileChange) once.
function watchOneSchemaEdit(): void {
  let sent = false
  vi.mocked(fsWatch).mockReturnValue({
    [Symbol.asyncIterator]() {
      return {
        next: async () => {
          if (sent) return { done: true as const, value: undefined }
          sent = true
          return { done: false as const, value: { eventType: 'change', filename: 'paragraph-types/paragraph--card.json' } }
        },
      }
    },
  } as never)
}


// The values each sql`…` template bound, for the templates whose text contains
// `fragment`: what the command sent to the database.
async function boundValues(fragment: string): Promise<unknown[][]> {
  const { sql } = await import('@bobbykim/manguito-cms-db')
  return vi.mocked(sql).mock.calls
    .filter(([strings]) => (strings as unknown as string[]).join('').includes(fragment))
    .map(([, ...values]) => values)
}

describe('runDev', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(resolveConfig).mockResolvedValue(MOCK_CONFIG as never)
    vi.mocked(walkSchemaDirectory).mockReturnValue({ ok: true, value: [] })
    vi.mocked(loadSchemaFile).mockReturnValue({ ok: true, value: '{}' })
    vi.mocked(parseRoles).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(parseRoutes).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(buildSchemaRegistry).mockReturnValue({ content_types: {}, paragraph_types: {}, taxonomy_types: {} } as never)
    vi.mocked(resolveSchemaConfig).mockReturnValue({ base_path: '/fake/schemas', folders: {} } as never)
    vi.mocked(loadVersionSnapshots).mockReturnValue({ ok: true, value: [] } as never)
    vi.mocked(computeVersionModel).mockReturnValue({
      ok: true,
      value: { current: 'v1', live: ['v1'], union: {}, projections: {} },
    } as never)
    vi.mocked(findSchemaDeprecations).mockReturnValue([])
    vi.mocked(validateCrossReferences).mockReturnValue([])
    vi.mocked(findConstraintNameCollisions).mockReturnValue([])
    vi.mocked(reduceVersionModel).mockImplementation(
      (model: { current: string; live: string[]; projections: unknown }) => ({
        current: model.current,
        live: model.live,
        projections: model.projections,
      }) as never,
    )
    vi.mocked(ensureLinkConstraints).mockResolvedValue([])
    vi.mocked(generateDrizzleConfig).mockResolvedValue(undefined)
    vi.mocked(generateSchemaRegistry).mockResolvedValue(undefined)
    vi.mocked(generateForms).mockResolvedValue(undefined)
    vi.mocked(generateNav).mockResolvedValue(undefined)
    vi.mocked(writeManguitoEnv).mockResolvedValue(false)
    vi.mocked(loadProgrammaticResolvers).mockResolvedValue(new Map())
    vi.mocked(createCmsApp).mockReturnValue({ app: { fetch: vi.fn() } } as never)
    vi.mocked(createViteServer).mockResolvedValue({ middlewares: vi.fn() } as never)
    vi.mocked(httpCreateServer).mockReturnValue({ listen: vi.fn() } as never)
    vi.mocked(fsWatch).mockReturnValue({
      [Symbol.asyncIterator]() {
        return { next: async () => ({ done: true as const, value: undefined }) }
      },
    } as never)
    mockPrompt.input.mockResolvedValue('admin@example.com')
    mockPrompt.password.mockResolvedValue('Password1!')
    mockPrompt.confirm.mockResolvedValue(true)
    mockPrompt.select.mockResolvedValue('')
    vi.mocked(createPromptAdapter).mockReturnValue(mockPrompt)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })

  it('calls all key startup steps when existing admin is present', async () => {
    // tablesExist=true, adminCount=1 — normal startup, no first-run prompts
    const db = makeDb([{ rows: [{ count: 1 }] }])
    vi.mocked(connectDb).mockResolvedValue(db as never)

    await runDev({}, { cwd: FAKE_CWD })

    expect(connectDb).toHaveBeenCalled()
    expect(db.tableExists).toHaveBeenCalledWith('users')
    expect(walkSchemaDirectory).toHaveBeenCalled()
    expect(generateDrizzleConfig).toHaveBeenCalled()
    expect(generateSchemaRegistry).toHaveBeenCalled()
    expect(generateForms).toHaveBeenCalled()
    expect(generateNav).toHaveBeenCalled()
    expect(createCmsApp).toHaveBeenCalled()
    // The only automated link between the version-model work and a running
    // server: without this, createCmsApp could silently stop receiving
    // `versions` and every test above would still pass green.
    expect(vi.mocked(createCmsApp).mock.calls[0]![0]).toHaveProperty('versions')
    expect(createViteServer).toHaveBeenCalled()
    // fs.allow must include the project cwd so Vite can serve sibling deps
    // (e.g. @fontsource fonts) that live outside the admin package root.
    expect(vi.mocked(createViteServer).mock.calls[0]?.[0]?.server?.fs?.allow).toContain(FAKE_CWD)
    expect(httpCreateServer).toHaveBeenCalled()
  })

  // Starts dev with `prefix` and sends one GET through its HTTP handler. The two
  // backends answer differently — Hono with 418 "hono", Vite with 200 "vite" —
  // so the returned status and body show which one the client actually got.
  async function routeInDev(prefix: string, url: string, adminPrefix = '/admin') {
    vi.mocked(resolveConfig).mockResolvedValue({
      ...MOCK_CONFIG,
      api: { prefix },
      admin: { prefix: adminPrefix },
    } as never)
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    const middlewares = vi.fn((_req: unknown, res: { statusCode: number; end: (b: string) => void }) => {
      res.statusCode = 200
      res.end('vite')
    })
    vi.mocked(createViteServer).mockResolvedValue({ middlewares } as never)
    const fetch = vi.fn(async () => new Response('hono', { status: 418 }))
    vi.mocked(createCmsApp).mockReturnValue({ app: { fetch } } as never)

    await runDev({}, { cwd: FAKE_CWD })
    const handler = vi.mocked(httpCreateServer).mock.calls[0]![0] as unknown as (
      req: { url: string; method: string; headers: Record<string, string> },
      res: unknown,
    ) => Promise<void>
    const res = {
      statusCode: 0,
      body: '',
      setHeader: vi.fn(),
      end(chunk?: string | Buffer) {
        this.body = chunk === undefined ? '' : chunk.toString()
      },
    }
    await handler({ url, method: 'GET', headers: {} }, res)
    return { status: res.statusCode, body: res.body }
  }

  it('sends admin pages to Vite, not the API, when the prefix is empty', async () => {
    // MUTATION: read `config.api.prefix ?? '/api'` instead of the api's
    // normalizePrefix (#162). '' is not nullish, and every path starts with '',
    // so the admin page would be bridged to Hono.
    expect(await routeInDev('', '/admin/content')).toEqual({ status: 200, body: 'vite' })
  })

  it('sends the admin API under a custom admin prefix to the API, and its pages to Vite', async () => {
    // MUTATION: call isBackendPath without the admin prefix, so only
    // /admin/api reaches Hono (#171).
    expect(await routeInDev('/api', '/dashboard/api/config', '/dashboard')).toEqual({ status: 418, body: 'hono' })
    vi.mocked(httpCreateServer).mockClear()
    expect(await routeInDev('/api', '/dashboard/content', '/dashboard')).toEqual({ status: 200, body: 'vite' })
  })

  it('hands Vite the normalized prefixes', async () => {
    // MUTATION: pass the raw 'dashboard/' to createDevViteConfig. That the
    // served SPA then uses these is shown against real Vite in
    // dev-vite-config.test.ts.
    vi.mocked(resolveConfig).mockResolvedValue({
      ...MOCK_CONFIG,
      api: { prefix: '/api' },
      admin: { prefix: 'dashboard/' },
    } as never)
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)

    await runDev({}, { cwd: FAKE_CWD })

    expect(vi.mocked(createViteServer).mock.calls[0]![0]!.define).toEqual({
      __ADMIN_PREFIX__: '"/dashboard"',
      __API_PREFIX__: '"/api"',
    })
  })

  it('sends a versioned GraphQL endpoint to the API', async () => {
    // MUTATION: bridge only an exact /graphql, as dev did before.
    // /graphql/v1 then got the admin shell from Vite.
    expect(await routeInDev('/api', '/graphql/v1')).toEqual({ status: 418, body: 'hono' })
  })

  it('adds link constraints before the startup push', async () => {
    // MUTATION: call ensureLinkConstraints after runDevMigration. The push then
    // reaches drizzle-kit's truncate prompt on a link table holding duplicates.
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)

    await runDev({}, { cwd: FAKE_CWD })

    expect(ensureLinkConstraints).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ensureLinkConstraints).mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(runDevMigration).mock.invocationCallOrder[0]!,
    )
  })

  it('reports duplicate links removed at startup, and stays quiet when none were', async () => {
    // MUTATION: print a line for every entry, not only those with removed > 0.
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    vi.mocked(ensureLinkConstraints).mockResolvedValue([
      { table: 'junction_content_post_tags', removed: 3 },
      { table: 'junction_content_post_authors', removed: 0 },
    ])

    await runDev({}, { cwd: FAKE_CWD })

    expect(process.stdout.write).toHaveBeenCalledWith(
      expect.stringContaining('Removed 3 duplicate links from junction_content_post_tags'),
    )
    const printed = vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('')
    expect(printed).not.toContain('junction_content_post_authors')
  })

  it('adds link constraints again before the push on a schema reload', async () => {
    // MUTATION: call ensureLinkConstraints only at startup. A link table added
    // or changed while dev runs then reaches the truncate prompt on reload.
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()

    await runDev({}, { cwd: FAKE_CWD })
    await vi.waitFor(() => expect(runDevMigration).toHaveBeenCalledTimes(2))

    expect(ensureLinkConstraints).toHaveBeenCalledTimes(2)
    expect(vi.mocked(ensureLinkConstraints).mock.invocationCallOrder[1]!).toBeLessThan(
      vi.mocked(runDevMigration).mock.invocationCallOrder[1]!,
    )
  })

  it('serves the admin API under the custom prefix from the reloaded app after a schema edit', async () => {
    // MUTATION: pass adminPrefix only in the startup call, so the reloaded
    // app serves /admin/api again; or never install the reloaded app, so the
    // startup app keeps answering.
    vi.mocked(resolveConfig).mockResolvedValue({ ...MOCK_CONFIG, admin: { prefix: '/dashboard' } } as never)
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    vi.mocked(createViteServer).mockResolvedValue({
      middlewares: (_req: unknown, res: { statusCode: number; end: (b: string) => void }) => {
        res.statusCode = 200
        res.end('vite')
      },
    } as never)
    // Each app stands in for Hono: it answers only under the admin prefix it
    // was given, and says which build it is.
    let built = 0
    vi.mocked(createCmsApp).mockImplementation(((options: { adminPrefix?: string }) => {
      const label = built++ === 0 ? 'startup app' : 'reloaded app'
      const root = `${options.adminPrefix ?? '/admin'}/api`
      return {
        app: {
          fetch: async (req: Request) =>
            new URL(req.url).pathname.startsWith(`${root}/`)
              ? new Response(label, { status: 200 })
              : new Response('not found', { status: 404 }),
        },
      }
    }) as never)
    watchOneSchemaEdit()

    await runDev({}, { cwd: FAKE_CWD })
    // The swap follows the build: wait for the reload to report it finished.
    await vi.waitFor(() => expect(process.stdout.write).toHaveBeenCalledWith('✔ Schema updated\n'))

    const handler = vi.mocked(httpCreateServer).mock.calls[0]![0] as unknown as (
      req: { url: string; method: string; headers: Record<string, string> },
      res: unknown,
    ) => Promise<void>
    const res = {
      statusCode: 0,
      body: '',
      setHeader: vi.fn(),
      end(chunk?: string | Buffer) {
        this.body = chunk === undefined ? '' : chunk.toString()
      },
    }
    await handler({ url: '/dashboard/api/config', method: 'GET', headers: { host: 'localhost' } }, res)

    expect({ status: res.statusCode, body: res.body }).toEqual({ status: 200, body: 'reloaded app' })
  })

  it('keeps the previous app when ensureLinkConstraints throws on reload', async () => {
    // MUTATION: call ensureLinkConstraints outside the reload's try/catch, or
    // let the reload continue past a throw. Dev then pushes anyway or swaps in
    // an app whose link tables were not constrained. A catch shared with the
    // push reports it as `drizzle-kit push failed`, so the message is pinned.
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    vi.mocked(ensureLinkConstraints).mockResolvedValueOnce([]).mockRejectedValue(new Error('db down'))

    await runDev({}, { cwd: FAKE_CWD })
    await vi.waitFor(() => expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('db down')))

    expect(process.stderr.write).toHaveBeenCalledWith('⚠ Adding link constraints failed: db down\n')
    expect(process.stderr.write).not.toHaveBeenCalledWith(expect.stringContaining('drizzle-kit push failed'))
    expect(runDevMigration).toHaveBeenCalledTimes(1) // startup only
    expect(createCmsApp).toHaveBeenCalledTimes(1)
  })

  it('triggers first-admin prompt when no admin user exists in DB', async () => {
    // adminCount=0 → prompt for credentials, role lookup, INSERT
    const db = makeDb([
      { rows: [{ count: 0 }] },              // admin count
      { rows: [] },                           // email uniqueness
      { rows: [{ id: 'role-admin' }] },       // role lookup
      { rows: [] },                           // INSERT
    ])
    vi.mocked(connectDb).mockResolvedValue(db as never)

    await runDev({}, { cwd: FAKE_CWD })

    expect(mockPrompt.input).toHaveBeenCalled()
    expect(mockPrompt.password).toHaveBeenCalled()
  })

  // #112: the API stores and looks up emails trimmed and lowercased, so the
  // first admin must be stored that way or they can't log in.
  // MUTATION: store the email as typed → the INSERT binds ' Admin@Example.COM '.
  it('stores the first admin\'s email trimmed and lowercased', async () => {
    const db = makeDb([
      { rows: [{ count: 0 }] },              // admin count
      { rows: [] },                           // email uniqueness
      { rows: [{ id: 'role-admin' }] },       // role lookup
      { rows: [] },                           // INSERT
    ])
    vi.mocked(connectDb).mockResolvedValue(db as never)
    mockPrompt.input.mockResolvedValue(' Admin@Example.COM ')

    await runDev({}, { cwd: FAKE_CWD })

    const [insert] = await boundValues('INSERT INTO users')
    expect(insert).toContain('admin@example.com')
  })

  // Lowercasing makes a typed 'Editor@Example.com' collide with the API's
  // 'editor@example.com'. Without a check, the INSERT broke the unique
  // constraint and crashed dev.
  // MUTATION: drop the uniqueness check → the first email is inserted.
  it('re-prompts a first-admin email another user already has', async () => {
    const db = makeDb([
      { rows: [{ count: 0 }] },              // admin count
      { rows: [{ exists: 1 }] },              // email uniqueness: taken
      { rows: [] },                           // email uniqueness: free
      { rows: [{ id: 'role-admin' }] },       // role lookup
      { rows: [] },                           // INSERT
    ])
    vi.mocked(connectDb).mockResolvedValue(db as never)
    mockPrompt.input.mockResolvedValueOnce('Editor@Example.com').mockResolvedValueOnce('new@example.com')

    await runDev({}, { cwd: FAKE_CWD })

    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('already exists'))
    const [insert] = await boundValues('INSERT INTO users')
    expect(insert).toContain('new@example.com')
    expect(insert).not.toContain('editor@example.com')
  })

  // MUTATION: drop the format check → a blank email is stored as ''.
  it('re-prompts a malformed first-admin email', async () => {
    const db = makeDb([
      { rows: [{ count: 0 }] },              // admin count
      { rows: [] },                           // email uniqueness
      { rows: [{ id: 'role-admin' }] },       // role lookup
      { rows: [] },                           // INSERT
    ])
    vi.mocked(connectDb).mockResolvedValue(db as never)
    mockPrompt.input.mockResolvedValueOnce('   ').mockResolvedValueOnce('new@example.com')

    await runDev({}, { cwd: FAKE_CWD })

    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Invalid email format'))
    const [insert] = await boundValues('INSERT INTO users')
    expect(insert).toContain('new@example.com')
  })

  it('skips first-admin prompt when an admin user already exists', async () => {
    // adminCount=1 → no prompts
    const db = makeDb([{ rows: [{ count: 1 }] }])
    vi.mocked(connectDb).mockResolvedValue(db as never)

    await runDev({}, { cwd: FAKE_CWD })

    expect(mockPrompt.input).not.toHaveBeenCalled()
    expect(mockPrompt.password).not.toHaveBeenCalled()
  })

  it('exits 1 with the push error and its hint at startup', async () => {
    // MUTATION: no catch around the startup push. The coded error then
    // escapes as a stack trace, without the hint.
    const PUSH_ERROR =
      'PUSH_NEEDS_TERMINAL: drizzle-kit push needs to ask whether a column or table was renamed, ' +
      'and there is no terminal to ask in. The database was not changed.'
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    vi.mocked(runDevMigration).mockRejectedValueOnce(new Error(PUSH_ERROR))

    await expect(runDev({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    const stderr = vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join('')
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(stderr).toContain(PUSH_ERROR)
    expect(stderr).toContain('Run `manguito dev` in a terminal.')
    expect(createViteServer).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it("keeps running when a reload's push needs a terminal", async () => {
    // MUTATION: exit on the coded error in the reload path too. A rename saved
    // while dev runs without a terminal would then stop the dev server.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    vi.mocked(runDevMigration)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('PUSH_NEEDS_TERMINAL: drizzle-kit push needs to ask'))

    try {
      await runDev({}, { cwd: FAKE_CWD })
      await vi.waitFor(() =>
        expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('PUSH_NEEDS_TERMINAL')),
      )
      // MUTATION: report it through the generic "push failed" line, which
      // drops the hint and leaves the developer with no next step.
      expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Run `manguito dev` in a terminal.'))
      expect(exitSpy).not.toHaveBeenCalled()
      expect(createCmsApp).toHaveBeenCalledTimes(1) // startup only: no hot-swap
    } finally {
      exitSpy.mockRestore()
    }
  })

  const PUSH_FAILED =
    'DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed. ' +
    'Its output is above. First error: Error: boom'

  it('exits 1 with a drizzle-kit error at startup', async () => {
    // MUTATION: catch only PUSH_NEEDS_TERMINAL at startup. dev then crashes
    // with a stack trace.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    vi.mocked(runDevMigration).mockRejectedValueOnce(new Error(PUSH_FAILED))

    await expect(runDev({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    const stderr = vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join('')
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(stderr).toContain(PUSH_FAILED)
    expect(createViteServer).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it("keeps running when a reload's push reports a drizzle-kit error", async () => {
    // MUTATION: exit on it in the reload path, or report it through the
    // generic "drizzle-kit push failed:" line.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    vi.mocked(runDevMigration).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error(PUSH_FAILED))

    try {
      await runDev({}, { cwd: FAKE_CWD })
      await vi.waitFor(() =>
        expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('DRIZZLE_KIT_FAILED')),
      )
      const stderr = vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join('')
      expect(stderr).not.toContain('drizzle-kit push failed:')
      expect(exitSpy).not.toHaveBeenCalled()
      expect(createCmsApp).toHaveBeenCalledTimes(1) // startup only: no hot-swap
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('exits with guided error and does not start the server when schema parse fails', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    const db = makeDb([{ rows: [{ count: 1 }] }])
    vi.mocked(connectDb).mockResolvedValue(db as never)
    vi.mocked(walkSchemaDirectory).mockReturnValue({
      ok: false,
      errors: [{ file: 'schemas/blog.json', message: 'unknown field type' }],
    } as never)

    await expect(runDev({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(createViteServer).not.toHaveBeenCalled()
    expect(httpCreateServer).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('prints schema deprecations', async () => {
    // MUTATION: drop printSchemaDeprecations from loadValidatedSchema. Dev then
    // serves a deprecated schema construct without telling the author. Warnings
    // go to stdout.
    const db = makeDb([{ rows: [{ count: 1 }] }])
    vi.mocked(connectDb).mockResolvedValue(db as never)
    vi.mocked(findSchemaDeprecations).mockReturnValue([{
      source_file: 'schemas/content-types/post.json',
      type_name: 'post',
      field_name: 'tags',
      message: 'uses a deprecated construct',
    }])

    await runDev({}, { cwd: FAKE_CWD })

    expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('uses a deprecated construct'))
  })

  it('stops on schema reference errors before migrating the database', async () => {
    // MUTATION: skip validateCrossReferences at dev startup (only `manguito
    // validate` ran it before #65), or run it after runDevMigration. Dev then
    // serves a paragraph many-to-many reference whose links are dropped.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    const db = makeDb([{ rows: [{ count: 1 }] }])
    vi.mocked(connectDb).mockResolvedValue(db as never)
    vi.mocked(validateCrossReferences).mockReturnValue([{ file: 'schemas/paragraph-types/paragraph--card.json', code: 'UNSUPPORTED_RELATION', message: 'Field "tags" in "paragraph--card" is a many-to-many reference' }] as never)

    await expect(runDev({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('paragraph--card'))
    expect(runDevMigration).not.toHaveBeenCalled()
    expect(httpCreateServer).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })

  it('keeps the last good schema when an edit introduces a reference error', async () => {
    // MUTATION: drop the validateCrossReferences check in onSchemaFileChange.
    // The edit is then regenerated and hot-swapped, so a paragraph many-to-many
    // reference added while dev runs drops its links again (#65).
    const db = makeDb([{ rows: [{ count: 1 }] }])
    vi.mocked(connectDb).mockResolvedValue(db as never)
    watchOneSchemaEdit()
    vi.mocked(validateCrossReferences)
      .mockReturnValueOnce([])
      .mockReturnValue([{ file: 'schemas/paragraph-types/paragraph--card.json', code: 'UNSUPPORTED_RELATION', message: 'Field "tags" in "paragraph--card" is a many-to-many reference' }] as never)

    await runDev({}, { cwd: FAKE_CWD })
    await vi.waitFor(() => expect(validateCrossReferences).toHaveBeenCalledTimes(2))

    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Changes not applied'))
    expect(generateSchemaRegistry).toHaveBeenCalledTimes(1) // startup only
  })

  it('writes manguito-env.d.ts at startup', async () => {
    // MUTATION: drop the writeManguitoEnv call from runDev's startup codegen.
    // A fresh `manguito dev` then leaves ctx untyped until the first schema edit.
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)

    await runDev({}, { cwd: FAKE_CWD })

    expect(writeManguitoEnv).toHaveBeenCalledTimes(1)
    expect(writeManguitoEnv).toHaveBeenCalledWith(
      FAKE_CWD,
      { content_types: {}, paragraph_types: {}, taxonomy_types: {} },
    )
  })

  it('rewrites manguito-env.d.ts from the reloaded schemas on a good schema reload', async () => {
    // MUTATION: call writeManguitoEnv only at startup, or hand the reload's
    // write the startup registry. A field added while dev runs then leaves the
    // typed ctx stale until dev restarts. The writer's file output is tested
    // against real files in types.test.ts.
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    const startup = { content_types: {}, paragraph_types: {}, taxonomy_types: {} }
    const reloaded = { content_types: { 'content--added': {} }, paragraph_types: {}, taxonomy_types: {} }
    vi.mocked(buildSchemaRegistry)
      .mockReturnValueOnce(startup as never)
      .mockReturnValue(reloaded as never)
    vi.mocked(writeManguitoEnv).mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await runDev({}, { cwd: FAKE_CWD })
    await vi.waitFor(() => expect(writeManguitoEnv).toHaveBeenCalledTimes(2))

    expect(vi.mocked(writeManguitoEnv).mock.calls[0]).toEqual([FAKE_CWD, startup])
    expect(vi.mocked(writeManguitoEnv).mock.calls[1]).toEqual([FAKE_CWD, reloaded])
    await vi.waitFor(() =>
      expect(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('Updated src/manguito-env.d.ts'))
    )
  })

  it('keeps manguito-env.d.ts when a reload fails its checks', async () => {
    // MUTATION: write the file before the reload's checks. A broken edit then
    // rewrites the types for a schema dev is not serving.
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    vi.mocked(validateCrossReferences)
      .mockReturnValueOnce([])
      .mockReturnValue([{ file: 'schemas/paragraph-types/paragraph--card.json', code: 'UNSUPPORTED_RELATION', message: 'bad' }] as never)

    await runDev({}, { cwd: FAKE_CWD })
    await vi.waitFor(() => expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Changes not applied')))

    expect(writeManguitoEnv).toHaveBeenCalledTimes(1) // startup only
  })

  it('keeps running when an edit has a schema parse error', async () => {
    // MUTATION: let parseProjectSchemas call process.exit(1) again, as it did when
    // the reload's try/catch could never fire. A typo saved while dev runs then
    // stops the dev server (#72).
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    vi.mocked(walkSchemaDirectory)
      .mockReturnValueOnce({ ok: true, value: [] })
      .mockReturnValue({ ok: false, errors: [{ file: 'schemas/x.json', message: 'bad json' }] } as never)

    try {
      await runDev({}, { cwd: FAKE_CWD })
      await vi.waitFor(() => expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Changes not applied')))

      expect(exitSpy).not.toHaveBeenCalled()
      expect(generateSchemaRegistry).toHaveBeenCalledTimes(1) // startup only
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('regenerates nothing when an edit breaks the version model', async () => {
    // MUTATION: check the version model after regenerating the .manguito
    // artifacts (the old order). They then describe the rejected schema while
    // the server keeps serving the previous one (#72).
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    vi.mocked(computeVersionModel)
      .mockReturnValueOnce({ ok: true, value: { current: 'v1', live: ['v1'], union: {}, projections: {} } } as never)
      .mockReturnValue({
        ok: false,
        errors: [{ file: 'schemas/versions/v1', code: 'FIELD_TYPE_CHANGED_WHILE_LIVE', message: 'type changed' }],
      } as never)

    await runDev({}, { cwd: FAKE_CWD })
    await vi.waitFor(() => expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Changes not applied')))

    // Each regeneration step, the push and the hot-swap ran once: at startup.
    expect(generateDrizzleConfig).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(generateSchemaRegistry).toHaveBeenCalledTimes(1)
    expect(generateForms).toHaveBeenCalledTimes(1)
    expect(generateNav).toHaveBeenCalledTimes(1)
    expect(runDevMigration).toHaveBeenCalledTimes(1)
    expect(createCmsApp).toHaveBeenCalledTimes(1)
  })

  it('keeps running when a reload throws, such as a broken resolver file', async () => {
    // MUTATION: call onSchemaFileChange from the watcher without reloadSafely.
    // The throw then rejects the watcher loop: an unhandled rejection that
    // ends dev, and the loop stops watching either way.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()
    vi.mocked(loadProgrammaticResolvers)
      .mockResolvedValueOnce(new Map())
      .mockRejectedValue(new Error('x.ts does not default-export a programmaticField()'))

    try {
      await runDev({}, { cwd: FAKE_CWD })
      await vi.waitFor(() => expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('Reload failed')))

      expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('does not default-export'))
      expect(exitSpy).not.toHaveBeenCalled()
      expect(createCmsApp).toHaveBeenCalledTimes(1) // startup only: no hot-swap
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('does not reload when a declaration file changes in the resolvers directory', async () => {
    // MUTATION: filter resolver watcher events with /\.(ts|mjs|js)$/ instead of
    // isResolverFile. With programmatic.dir at ./src, each reload's own write of
    // src/manguito-env.d.ts then queues a second full reload.
    vi.mocked(existsSync).mockReturnValue(true) // starts the programmatic watcher
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    const events = (...filenames: string[]) =>
      ({
        [Symbol.asyncIterator]() {
          let i = 0
          return {
            next: async () =>
              i < filenames.length
                ? { done: false as const, value: { eventType: 'change', filename: filenames[i++] } }
                : { done: true as const, value: undefined },
          }
        },
      }) as never
    vi.mocked(fsWatch)
      .mockImplementationOnce(() => events())
      .mockImplementationOnce(() => events('manguito-env.d.ts'))

    await runDev({}, { cwd: FAKE_CWD })
    for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve))

    expect(runDevMigration).toHaveBeenCalledTimes(1) // startup only
    expect(createCmsApp).toHaveBeenCalledTimes(1)
  })

  it('runs reloads from both watchers one at a time', async () => {
    // MUTATION: give each watcher its own queue, or call reloadSafely
    // directly. The two reloads then overlap, and the second one's
    // generateDrizzleConfig runs before the first reload finishes.
    vi.mocked(existsSync).mockReturnValue(true) // starts the programmatic watcher
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    const oneEvent = (filename: string) => {
      let sent = false
      return {
        [Symbol.asyncIterator]() {
          return {
            next: async () => {
              if (sent) return { done: true as const, value: undefined }
              sent = true
              return { done: false as const, value: { eventType: 'change', filename } }
            },
          }
        },
      } as never
    }
    vi.mocked(fsWatch)
      .mockImplementationOnce(() => oneEvent('paragraph-types/paragraph--card.json'))
      .mockImplementationOnce(() => oneEvent('post.ts'))
    let release!: () => void
    const firstReload = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.mocked(runDevMigration).mockResolvedValueOnce(undefined).mockReturnValueOnce(firstReload)

    try {
      await runDev({}, { cwd: FAKE_CWD })
      await vi.waitFor(() => expect(runDevMigration).toHaveBeenCalledTimes(2)) // startup + first reload
      await new Promise<void>((resolve) => setImmediate(resolve))
      // Startup generated once; the first reload once. The second must wait.
      expect(generateDrizzleConfig).toHaveBeenCalledTimes(2)

      release()
      await vi.waitFor(() => expect(runDevMigration).toHaveBeenCalledTimes(3))
      expect(generateDrizzleConfig).toHaveBeenCalledTimes(3)
    } finally {
      vi.mocked(existsSync).mockReset()
    }
  })

  it('forwards config.api.rateLimit to createCmsApp', async () => {
    vi.mocked(resolveConfig).mockResolvedValue({
      ...MOCK_CONFIG,
      api: { prefix: '/api', rateLimit: { findAll: '*' } },
    } as never)
    const db = makeDb([{ rows: [{ count: 1 }] }])
    vi.mocked(connectDb).mockResolvedValue(db as never)

    await runDev({}, { cwd: FAKE_CWD })

    expect(createCmsApp).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimit: { findAll: '*' } }),
    )
  })

  it('forwards config.programmatic.cache to createCmsApp at startup and on reload', async () => {
    // MUTATION: pass it in only one of the two createCmsApp calls.
    vi.mocked(resolveConfig).mockResolvedValue({
      ...MOCK_CONFIG,
      programmatic: { dir: './src/programmatic', cache: { max_entries: 5 } },
    } as never)
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    watchOneSchemaEdit()

    await runDev({}, { cwd: FAKE_CWD })
    await vi.waitFor(() => expect(process.stdout.write).toHaveBeenCalledWith('✔ Schema updated\n'))

    const calls = vi.mocked(createCmsApp).mock.calls
    expect(calls).toHaveLength(2)
    for (const [options] of calls) {
      expect(options).toEqual(expect.objectContaining({ programmatic: { cache: { max_entries: 5 } } }))
    }
  })

  it('points an invalid version model at `manguito validate`', async () => {
    // validate now runs the same check, so it is the command that shows these
    // errors in full. MUTATION: keep 'manguito version:diff' as the command
    // named in dev's startup error.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('process.exit') })
    vi.mocked(connectDb).mockResolvedValue(makeDb([{ rows: [{ count: 1 }] }]) as never)
    vi.mocked(computeVersionModel).mockReturnValue({
      ok: false,
      errors: [{ file: 'schemas/versions/v1', code: 'FIELD_TYPE_CHANGED_WHILE_LIVE', message: 'type changed' }],
    } as never)

    await expect(runDev({}, { cwd: FAKE_CWD })).rejects.toThrow('process.exit')

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('manguito validate'))
    expect(process.stderr.write).not.toHaveBeenCalledWith(expect.stringContaining('version:diff'))
    // Refused before the database is migrated to a schema dev will not serve.
    // MUTATION: check the version model after runDevMigration (the old order).
    expect(runDevMigration).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })
})
