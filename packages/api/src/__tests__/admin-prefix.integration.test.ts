import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { createPostgresAdapter } from '@bobbykim/manguito-cms-db'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import type { SchemaRegistry, ParsedRole } from '@bobbykim/manguito-cms-core'
import { hashPassword } from '@bobbykim/manguito-cms-core'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'

// #171: with adminPrefix '/dashboard', the admin API, its auth middleware, the
// refresh cookie and the password-change exemption all live under
// /dashboard/api. Setup mirrors auth.integration.test.ts.

const DB_URL = process.env['DB_URL']
if (!DB_URL) throw new Error('DB_URL must be set in .env.test before running integration tests')

// ─── Constants ────────────────────────────────────────────────────────────────

const ADMIN_ID    = 'a0171000-0000-0000-0000-000000000001'
const ADMIN_EMAIL = 'admin@admin-prefix.test'
const ADMIN_PW    = 'admin-prefix-pw'
const CHANGER_ID    = 'a0171000-0000-0000-0000-000000000002'
const CHANGER_EMAIL = 'changer@admin-prefix.test'

// ─── Registry ─────────────────────────────────────────────────────────────────

const SYSTEM_ROLES: ParsedRole[] = [
  { name: 'admin',   label: 'Admin',   is_system: true, hierarchy_level: 0, permissions: [] },
  { name: 'manager', label: 'Manager', is_system: true, hierarchy_level: 1, permissions: [] },
  { name: 'editor',  label: 'Editor',  is_system: true, hierarchy_level: 2, permissions: [] },
  { name: 'writer',  label: 'Writer',  is_system: true, hierarchy_level: 3, permissions: [] },
  { name: 'viewer',  label: 'Viewer',  is_system: true, hierarchy_level: 4, permissions: [] },
]

const TEST_REGISTRY: SchemaRegistry = {
  routes: { base_paths: [] },
  roles: { roles: SYSTEM_ROLES, valid_permissions: [] },
  schemas: {},
  content_types: {},
  paragraph_types: {},
  taxonomy_types: {},
  enum_types: {},
  all_schemas: [],
}

// ─── DB lifecycle ─────────────────────────────────────────────────────────────

const pgAdapter = createPostgresAdapter({ url: DB_URL })
let db: DrizzlePostgresInstance
let adminHash: string

beforeAll(async () => {
  process.env['AUTH_SECRET'] = 'admin-prefix-test-secret'

  adminHash = await hashPassword(ADMIN_PW)

  await pgAdapter.connect()
  db = pgAdapter.getDb()

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS roles (
      id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
      name            VARCHAR(255) NOT NULL UNIQUE,
      label           VARCHAR(255) NOT NULL,
      is_system       BOOLEAN      NOT NULL DEFAULT false,
      hierarchy_level INTEGER      NOT NULL UNIQUE,
      permissions     TEXT[]       NOT NULL DEFAULT '{}',
      created_at      TIMESTAMP    NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMP    NOT NULL DEFAULT NOW()
    )
  `))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS users (
      id                   UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
      email                VARCHAR(255) NOT NULL UNIQUE,
      password_hash        VARCHAR(255) NOT NULL,
      role_id              UUID         NOT NULL REFERENCES roles(id),
      token_version        INTEGER      NOT NULL DEFAULT 0,
      must_change_password BOOLEAN      NOT NULL DEFAULT false,
      created_at           TIMESTAMP    NOT NULL DEFAULT NOW(),
      updated_at           TIMESTAMP    NOT NULL DEFAULT NOW()
    )
  `))
  // Add Phase 6 column if the table pre-dates it (idempotent)
  await db.execute(sql.raw(
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false`,
  ))

  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS media (
      id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
      url             VARCHAR(2048) NOT NULL,
      mime_type       VARCHAR(255)  NOT NULL,
      alt             VARCHAR(255),
      file_size       INTEGER       NOT NULL,
      width           INTEGER,
      height          INTEGER,
      duration        INTEGER,
      created_at      TIMESTAMP     NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMP     NOT NULL DEFAULT NOW()
    )
  `))

  // Full reset — truncating roles cascades to users (FK dependency)
  await db.execute(sql.raw('TRUNCATE TABLE roles CASCADE'))
  for (const role of SYSTEM_ROLES) {
    await db.execute(
      sql`INSERT INTO roles (name, label, is_system, hierarchy_level, permissions)
          VALUES (${role.name}, ${role.label}, ${role.is_system}, ${role.hierarchy_level}, '{}')`,
    )
  }
}, 30_000)

afterAll(async () => {
  await db.execute(sql.raw('TRUNCATE TABLE users'))
  await pgAdapter.disconnect()
  delete process.env['AUTH_SECRET']
})

beforeEach(async () => {
  await db.execute(sql.raw('TRUNCATE TABLE users'))

  await db.execute(
    sql`INSERT INTO users (id, email, password_hash, role_id, token_version, must_change_password)
        SELECT ${ADMIN_ID}, ${ADMIN_EMAIL}, ${adminHash}, r.id, 0, false
        FROM roles r WHERE r.name = 'admin'`,
  )
  await db.execute(
    sql`INSERT INTO users (id, email, password_hash, role_id, token_version, must_change_password)
        SELECT ${CHANGER_ID}, ${CHANGER_EMAIL}, ${adminHash}, r.id, 0, true
        FROM roles r WHERE r.name = 'admin'`,
  )
})

// ─── Helpers ──────────────────────────────────────────────────────────────────

// The app under test serves the admin panel, and so its API, at /dashboard.
function makeApp() {
  const { app } = createCmsApp({ storage: createLocalAdapter(), registry: TEST_REGISTRY, db, adminPrefix: '/dashboard' })
  return app
}

type App = ReturnType<typeof makeApp>

async function login(app: App, email: string, password: string, ip = '127.0.0.1') {
  return app.request('/dashboard/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ email, password }),
  })
}

function extractCookie(res: Response, name: string): string | undefined {
  const headers = res.headers.getSetCookie()
  for (const h of headers) {
    const [nameValue] = h.split(';')
    const eqIdx = (nameValue ?? '').indexOf('=')
    if (eqIdx === -1) continue
    const n = (nameValue ?? '').slice(0, eqIdx).trim()
    const v = (nameValue ?? '').slice(eqIdx + 1).trim()
    if (n === name) return v
  }
  return undefined
}

/** The `Path` attribute of the named cookie in the response's Set-Cookie headers. */
function cookiePath(res: Response, name: string): string | undefined {
  const header = res.headers.getSetCookie().find((h) => h.startsWith(`${name}=`))
  return header?.split(';').map((p) => p.trim()).find((p) => p.toLowerCase().startsWith('path='))?.slice('path='.length)
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('admin API under a custom admin prefix — integration', () => {
  it('signs in at <adminPrefix>/api/auth/login, with the refresh cookie scoped to <adminPrefix>/api/auth', async () => {
    // MUTATION: leave the refresh cookie's path at /admin/api/auth. The browser
    // then never sends it to /dashboard/api/auth/refresh.
    const res = await login(makeApp(), ADMIN_EMAIL, ADMIN_PW)

    expect(res.status).toBe(200)
    expect((await res.json() as { ok: boolean }).ok).toBe(true)
    expect(extractCookie(res, 'refresh_token')).toBeTruthy()
    expect(cookiePath(res, 'refresh_token')).toBe('/dashboard/api/auth')
  })

  it('serves no admin API at /admin/api', async () => {
    // MUTATION: register the auth routes on the default root as well.
    const res = await makeApp().request('/admin/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PW }),
    })
    expect(res.status).toBe(404)
  })

  it('requires a token under <adminPrefix>/api', async () => {
    // MUTATION: leave authMiddleware on /admin/api/*.
    const res = await makeApp().request('/dashboard/api/users')

    expect(res.status).toBe(401)
    expect((await res.json() as { error: { code: string } }).error.code).toBe('UNAUTHORIZED')
  })

  it('lets a user who must change their password reach only the change-password route', async () => {
    // MUTATION: keep the exemption at /admin/api/users/change-password. The
    // user is then refused everywhere, including where they must go. Or make
    // the change-password handler answer any error: the change must succeed.
    const app = makeApp()
    const token = extractCookie(await login(app, CHANGER_EMAIL, ADMIN_PW), 'auth_token')
    expect(token).toBeTruthy()
    const headers = { cookie: `auth_token=${token}`, 'content-type': 'application/json' }

    const users = await app.request('/dashboard/api/users', { headers })
    expect(users.status).toBe(403)
    expect((await users.json() as { error: { code: string } }).error.code).toBe('PASSWORD_CHANGE_REQUIRED')

    const change = await app.request('/dashboard/api/users/change-password', {
      method: 'POST',
      headers,
      body: JSON.stringify({ current_password: ADMIN_PW, new_password: 'a-new-password-1' }),
    })
    const body = await change.json() as { ok: boolean; error?: { code: string } }
    expect(change.status, JSON.stringify(body)).toBe(200)
    expect(body.ok).toBe(true)
  })

  it('clears the refresh cookie at <adminPrefix>/api/auth on logout', async () => {
    // MUTATION: leave clearAuthCookie's path at /admin/api/auth. The browser
    // then keeps the real cookie, which is scoped to /dashboard/api/auth.
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')

    const res = await app.request('/dashboard/api/auth/logout', {
      method: 'POST',
      headers: { cookie: `auth_token=${token}` },
    })

    expect(res.status).toBe(200)
    expect(cookiePath(res, 'refresh_token')).toBe('/dashboard/api/auth')
  })

  it('serves the admin document at <adminPrefix>/api/openapi.json, listing <adminPrefix>/api paths', async () => {
    // MUTATION: leave adminPrefix out of app.ts's createOpenApiDocuments call.
    // The document then lists /admin/api routes the app never registered, and
    // building it fails with a 500.
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')

    const res = await app.request('/dashboard/api/openapi.json', { headers: { cookie: `auth_token=${token}` } })

    expect(res.status).toBe(200)
    const paths = Object.keys((await res.json() as { paths: Record<string, unknown> }).paths)
    expect(paths.length).toBeGreaterThan(0)
    expect(paths.every((p) => p.startsWith('/dashboard/api/'))).toBe(true)
  })
})

