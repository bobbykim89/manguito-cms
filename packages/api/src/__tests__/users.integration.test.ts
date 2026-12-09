import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { sql } from 'drizzle-orm'
import { createPostgresAdapter } from '@bobbykim/manguito-cms-db'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import type { SchemaRegistry, ParsedRole } from '@bobbykim/manguito-cms-core'
import { hashPassword } from '@bobbykim/manguito-cms-core'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import { __resetLoginRateLimitStateForTests } from '../routes/admin/auth'

const DB_URL = process.env['DB_URL']
if (!DB_URL) throw new Error('DB_URL must be set in .env.test before running integration tests')

// ─── Constants ────────────────────────────────────────────────────────────────

const ADMIN_ID    = 'a0200000-0000-0000-0000-000000000001'
const EDITOR_ID   = 'a0200000-0000-0000-0000-000000000002'
const ADMIN_EMAIL  = 'admin@users-int.test'
const EDITOR_EMAIL = 'editor@users-int.test'
const ADMIN_PW     = 'users-admin-pw'
const EDITOR_PW    = 'users-editor-pw'
const MANAGER_ID    = 'a0200000-0000-0000-0000-000000000003'
const MANAGER_EMAIL = 'manager@users-int.test'
const MANAGER_PW    = 'users-manager-pw'

// ─── Registry (admin needs full user permissions for requirePermission) ────────

const SYSTEM_ROLES: ParsedRole[] = [
  {
    name: 'admin', label: 'Admin', is_system: true, hierarchy_level: 0,
    permissions: ['users:read', 'users:create', 'users:edit', 'users:delete',
                  'content:read', 'content:create', 'content:edit', 'content:delete'],
  },
  { name: 'manager', label: 'Manager', is_system: true, hierarchy_level: 1, permissions: ['users:read', 'users:edit', 'users:delete'] },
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
let editorHash: string

beforeAll(async () => {
  process.env['AUTH_SECRET'] = 'users-int-test-secret'

  adminHash  = await hashPassword(ADMIN_PW)
  editorHash = await hashPassword(EDITOR_PW)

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
      reference_count INTEGER       NOT NULL DEFAULT 0,
      created_at      TIMESTAMP     NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMP     NOT NULL DEFAULT NOW()
    )
  `))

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
  // Every test logs in, and the login limiter allows 10 per key per window.
  __resetLoginRateLimitStateForTests()
  await db.execute(sql.raw('TRUNCATE TABLE users'))

  await db.execute(
    sql`INSERT INTO users (id, email, password_hash, role_id, token_version, must_change_password)
        SELECT ${ADMIN_ID}, ${ADMIN_EMAIL}, ${adminHash}, r.id, 0, false
        FROM roles r WHERE r.name = 'admin'`,
  )

  await db.execute(
    sql`INSERT INTO users (id, email, password_hash, role_id, token_version, must_change_password)
        SELECT ${EDITOR_ID}, ${EDITOR_EMAIL}, ${editorHash}, r.id, 0, false
        FROM roles r WHERE r.name = 'editor'`,
  )
})

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeApp() {
  const { app } = createCmsApp({ storage: createLocalAdapter(), registry: TEST_REGISTRY, db })
  return app
}

type App = ReturnType<typeof makeApp>

async function login(app: App, email: string, password: string) {
  return app.request('/admin/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
    body: JSON.stringify({ email, password }),
  })
}

function extractCookie(res: Response, name: string): string | undefined {
  for (const h of res.headers.getSetCookie()) {
    const [nameValue] = h.split(';')
    const eqIdx = (nameValue ?? '').indexOf('=')
    if (eqIdx === -1) continue
    if ((nameValue ?? '').slice(0, eqIdx).trim() === name) {
      return (nameValue ?? '').slice(eqIdx + 1).trim()
    }
  }
  return undefined
}

async function authedRequest(
  app: App,
  path: string,
  authToken: string,
  init: RequestInit = {},
) {
  return app.request(path, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      cookie: `auth_token=${authToken}`,
    },
  })
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('User management — integration', () => {
  it('POST /admin/api/users → creates user, returns temporary_password once', async () => {
    const app = makeApp()

    const loginRes = await login(app, ADMIN_EMAIL, ADMIN_PW)
    const authToken = extractCookie(loginRes, 'auth_token')!

    const res = await authedRequest(app, '/admin/api/users', authToken, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'newuser@users-int.test', role: 'editor' }),
    })

    expect(res.status).toBe(201)
    const body = await res.json() as {
      ok: boolean
      data: {
        id: string
        email: string
        role: string
        temporary_password: string
        must_change_password: boolean
      }
    }
    expect(body.ok).toBe(true)
    expect(body.data.email).toBe('newuser@users-int.test')
    expect(body.data.role).toBe('editor')
    expect(typeof body.data.temporary_password).toBe('string')
    expect(body.data.temporary_password.length).toBeGreaterThan(0)
    expect(body.data.must_change_password).toBe(true)
  })

  it('GET /admin/api/users/:id → UserResponse does not include password_hash or token_version', async () => {
    const app = makeApp()

    const loginRes = await login(app, ADMIN_EMAIL, ADMIN_PW)
    const authToken = extractCookie(loginRes, 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, authToken)

    expect(res.status).toBe(200)
    const body = await res.json() as { ok: boolean; data: Record<string, unknown> }
    expect(body.ok).toBe(true)
    expect(body.data['id']).toBe(EDITOR_ID)
    expect(body.data['email']).toBe(EDITOR_EMAIL)
    expect(body.data['role']).toBe('editor')
    expect('password_hash'   in body.data).toBe(false)
    expect('token_version'   in body.data).toBe(false)
    expect('temporary_password' in body.data).toBe(false)
  })

  it('POST /admin/api/users/change-password → clears must_change_password, new password accepted', async () => {
    const app = makeApp()

    // Force must_change_password = true so we can verify it's cleared
    await db.execute(
      sql`UPDATE users SET must_change_password = true WHERE id = ${ADMIN_ID}`,
    )

    const loginRes = await login(app, ADMIN_EMAIL, ADMIN_PW)
    const authToken = extractCookie(loginRes, 'auth_token')!

    const changeRes = await authedRequest(app, '/admin/api/users/change-password', authToken, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ current_password: ADMIN_PW, new_password: 'brand-new-pw' }),
    })

    expect(changeRes.status).toBe(200)
    expect((await changeRes.json() as { ok: boolean }).ok).toBe(true)

    // Verify must_change_password was cleared in DB
    const row = await db.execute(
      sql`SELECT must_change_password FROM users WHERE id = ${ADMIN_ID}`,
    )
    expect((row.rows[0] as { must_change_password: boolean }).must_change_password).toBe(false)

    // Login with the new password should succeed
    const newLoginRes = await login(app, ADMIN_EMAIL, 'brand-new-pw')
    expect(newLoginRes.status).toBe(200)
  })

  it('POST /admin/api/users/change-password wrong current password → 401 INVALID_CREDENTIALS', async () => {
    const app = makeApp()

    const loginRes = await login(app, ADMIN_EMAIL, ADMIN_PW)
    const authToken = extractCookie(loginRes, 'auth_token')!

    const res = await authedRequest(app, '/admin/api/users/change-password', authToken, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ current_password: 'wrong-old-pw', new_password: 'new-pw' }),
    })

    expect(res.status).toBe(401)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('INVALID_CREDENTIALS')
  })

  it('role change increments token_version → existing token rejected as TOKEN_INVALID', async () => {
    const app = makeApp()

    // Editor logs in — captures their token before the role change
    const editorLoginRes = await login(app, EDITOR_EMAIL, EDITOR_PW)
    const editorToken = extractCookie(editorLoginRes, 'auth_token')!

    // Admin logs in to perform the role change
    const adminLoginRes = await login(app, ADMIN_EMAIL, ADMIN_PW)
    const adminToken = extractCookie(adminLoginRes, 'auth_token')!

    // Admin patches editor's role → triggers token_version increment
    const patchRes = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, adminToken, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'writer' }),
    })
    expect(patchRes.status).toBe(200)

    // The editor's old token is now stale (token_version mismatch)
    const staleRes = await authedRequest(app, '/admin/api/users', editorToken)
    expect(staleRes.status).toBe(401)
    const body = await staleRes.json() as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('TOKEN_INVALID')
  })

  // #119: the admin form resends the user's current role with every save, so an
  // email fix must not count as a role change and log the user out.
  // MUTATION: bump token_version whenever the body names a role → TOKEN_INVALID.
  it('PATCH the email with the current role unchanged → existing token still accepted', async () => {
    const app = makeApp()
    const editorToken = extractCookie(await login(app, EDITOR_EMAIL, EDITOR_PW), 'auth_token')!
    const adminToken = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const patchRes = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, adminToken, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fixed@users-int.test', role: 'editor' }),
    })
    expect(patchRes.status).toBe(200)

    // The editor has no users:read, so a token still in force gets 403, not 401.
    const res = await authedRequest(app, '/admin/api/users', editorToken)
    expect(res.status).toBe(403)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body.error.code).toBe('INSUFFICIENT_PERMISSION')
  })

  // Another admin changes the role between this PATCH's read of the user and its
  // update. The PATCH resends the role it read, which now differs from the
  // row's, so writing it is a role change and must revoke sessions.
  // MUTATION: decide the bump from the earlier read → role flips back with no
  // bump, and a token issued for the other role stays valid.
  it('PATCH overlapping another role change → the role it writes back still revokes sessions', async () => {
    const sqlText = (q: unknown) =>
      ((q as { queryChunks?: { value?: string[] }[] }).queryChunks ?? []).map((ch) => ch.value?.join('') ?? '').join('')
    let interleaved = false
    const racingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'execute') return Reflect.get(target, prop, receiver)
        return async (q: Parameters<DrizzlePostgresInstance['execute']>[0]) => {
          const result = await target.execute(q)
          if (!interleaved && sqlText(q).includes('SELECT id, email, role_id FROM users')) {
            interleaved = true
            await target.execute(sql`UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'writer'),
                                     token_version = token_version + 1 WHERE id = ${EDITOR_ID}`)
          }
          return result
        }
      },
    })
    const { app } = createCmsApp({ storage: createLocalAdapter(), registry: TEST_REGISTRY, db: racingDb })
    const adminToken = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, adminToken, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fixed@users-int.test', role: 'editor' }),
    })

    expect(res.status).toBe(200)
    expect(interleaved).toBe(true)
    const row = await db.execute(sql`SELECT token_version FROM users WHERE id = ${EDITOR_ID}`)
    expect(await roleOf(EDITOR_ID)).toBe('editor')
    expect((row.rows[0] as { token_version: number }).token_version).toBe(2)
  })

  // MUTATION: drop the conflict handling from POST → the unique violation surfaces as 500.
  it.each([
    ['the same email', EDITOR_EMAIL],
    ['the same email in another letter case', EDITOR_EMAIL.toUpperCase()],
  ])('POST /admin/api/users with %s as an existing user → 409 EMAIL_CONFLICT', async (_label, email) => {
    const app = makeApp()
    const authToken = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, '/admin/api/users', authToken, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, role: 'editor' }),
    })

    expect(res.status).toBe(409)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('EMAIL_CONFLICT')
    const count = await db.execute(sql`SELECT count(*)::int AS n FROM users`)
    expect((count.rows[0] as { n: number }).n).toBe(2)
  })

  // MUTATION: drop the conflict handling from PATCH → the unique violation surfaces as 500.
  it('PATCH /admin/api/users/:id to another user\'s email → 409 EMAIL_CONFLICT, email unchanged', async () => {
    const app = makeApp()
    const authToken = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, authToken, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: ADMIN_EMAIL.toUpperCase() }),
    })

    expect(res.status).toBe(409)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('EMAIL_CONFLICT')
    const row = await db.execute(sql`SELECT email FROM users WHERE id = ${EDITOR_ID}`)
    expect((row.rows[0] as { email: string }).email).toBe(EDITOR_EMAIL)
  })

  async function roleOf(id: string): Promise<string> {
    const res = await db.execute(sql`SELECT r.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ${id}`)
    return (res.rows[0] as { name: string }).name
  }

  async function seedManager() {
    await db.execute(
      sql`INSERT INTO users (id, email, password_hash, role_id, token_version, must_change_password)
          SELECT ${MANAGER_ID}, ${MANAGER_EMAIL}, ${await hashPassword(MANAGER_PW)}, r.id, 0, false
          FROM roles r WHERE r.name = 'manager'`,
    )
  }

  async function expectRefused(res: Response) {
    expect(res.status).toBe(403)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_PRIVILEGE' } })
  }

  // #111. The hierarchy check must weigh the target's current role, not only
  // the role the request asks for.
  // MUTATION: check only the requested role on PATCH → the manager demotes the admin.
  it('PATCH a higher-ranked user to a lower role → 403, role unchanged', async () => {
    await seedManager()
    const app = makeApp()
    const token = extractCookie(await login(app, MANAGER_EMAIL, MANAGER_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${ADMIN_ID}`, token, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'writer' }),
    })

    await expectRefused(res)
    expect(await roleOf(ADMIN_ID)).toBe('admin')
  })

  // #111. A user's own id in upper case names the same row, so it is still self.
  // MUTATION: check only the requested role on PATCH → the admin demotes themselves.
  it('PATCH your own role with your id in upper case → 403, role unchanged', async () => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${ADMIN_ID.toUpperCase()}`, token, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'editor' }),
    })

    await expectRefused(res)
    expect(await roleOf(ADMIN_ID)).toBe('admin')
  })

  // #111. MUTATION: drop the hierarchy check from DELETE → the self check compares ids
  // case-sensitively, so self-delete succeeds.
  it('DELETE your own account with your id in upper case → 403, account kept', async () => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${ADMIN_ID.toUpperCase()}`, token, { method: 'DELETE' })

    await expectRefused(res)
    expect(await roleOf(ADMIN_ID)).toBe('admin')
  })

  // #113. MUTATION: drop the PATCH email check → the email is saved as ''.
  it.each([
    ['empty', ''],
    ['whitespace-only', '   '],
    ['not a string', 42],
  ])('PATCH /admin/api/users/:id with an %s email → 422 VALIDATION_ERROR, email unchanged', async (_label, email) => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, token, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    })

    expect(res.status).toBe(422)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
    const row = await db.execute(sql`SELECT email FROM users WHERE id = ${EDITOR_ID}`)
    expect((row.rows[0] as { email: string }).email).toBe(EDITOR_EMAIL)
  })

  // #113 and #117 suppression: the fix each 422 message names (a non-empty,
  // well-formed email) is saved.
  // MUTATION: refuse every email on PATCH → this answers 422.
  it('PATCH /admin/api/users/:id with a non-empty email → 200, email saved lowercased', async () => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, token, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: ' Renamed@Users-Int.test ' }),
    })

    expect(res.status).toBe(200)
    const row = await db.execute(sql`SELECT email FROM users WHERE id = ${EDITOR_ID}`)
    expect((row.rows[0] as { email: string }).email).toBe('renamed@users-int.test')
  })

  // #115: a JSON body that isn't an object used to reach property reads and 500.
  const NOT_AN_OBJECT: [string, string][] = [['malformed JSON', '{'], ['null', 'null'], ['an array', '[]'], ['a string', '"x"']]

  async function expectValidationError(res: Response) {
    expect(res.status).toBe(422)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } })
  }

  // MUTATION: read body.role without checking the body is an object → 500.
  it.each(NOT_AN_OBJECT)('POST /admin/api/users with %s as the body → 422 VALIDATION_ERROR', async (_label, raw) => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, '/admin/api/users', token, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw,
    })

    await expectValidationError(res)
  })

  // MUTATION: read body.email without checking the body is an object → 500.
  it.each(NOT_AN_OBJECT)('PATCH /admin/api/users/:id with %s as the body → 422 VALIDATION_ERROR, user unchanged', async (_label, raw) => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, token, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: raw,
    })

    await expectValidationError(res)
    expect(await roleOf(EDITOR_ID)).toBe('editor')
  })

  // MUTATION: read body.current_password without checking the body is an object → 500.
  it.each(NOT_AN_OBJECT)('POST /admin/api/users/change-password with %s as the body → 401 INVALID_CREDENTIALS', async (_label, raw) => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, '/admin/api/users/change-password', token, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw,
    })

    expect(res.status).toBe(401)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body).toMatchObject({ ok: false, error: { code: 'INVALID_CREDENTIALS' } })
  })

  // MUTATION: read body.email without checking the body is an object → 500.
  it.each(NOT_AN_OBJECT)('POST /admin/api/auth/login with %s as the body → 401 INVALID_CREDENTIALS', async (_label, raw) => {
    const res = await makeApp().request('/admin/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
      body: raw,
    })

    expect(res.status).toBe(401)
    const body = await res.json() as { ok: boolean; error: { code: string } }
    expect(body).toMatchObject({ ok: false, error: { code: 'INVALID_CREDENTIALS' } })
  })

  // #117: the API refuses the malformed emails the CLI refuses.
  // MUTATION: drop the format check on POST → 201 and the user is stored.
  it('POST /admin/api/users with a malformed email → 422 VALIDATION_ERROR, no user created', async () => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, '/admin/api/users', token, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', role: 'editor' }),
    })

    await expectValidationError(res)
    const rows = await db.execute(sql`SELECT 1 FROM users WHERE email = 'not-an-email'`)
    expect(rows.rows).toHaveLength(0)
  })

  // MUTATION: drop the format check on PATCH → 200 and the email is replaced.
  it('PATCH /admin/api/users/:id with a malformed email → 422 VALIDATION_ERROR, email unchanged', async () => {
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, token, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email' }),
    })

    await expectValidationError(res)
    const row = await db.execute(sql`SELECT email FROM users WHERE id = ${EDITOR_ID}`)
    expect((row.rows[0] as { email: string }).email).toBe(EDITOR_EMAIL)
  })

  // The API stored any non-empty email before #117, and the admin form sends the
  // current email with every save, so an unchanged email isn't checked again.
  // MUTATION: check the format of an unchanged email → 422 and the role is stuck.
  it('PATCH the role of a user whose stored email predates the format check → 200', async () => {
    await db.execute(sql`UPDATE users SET email = 'ops@intranet' WHERE id = ${EDITOR_ID}`)
    const app = makeApp()
    const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

    const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, token, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ops@intranet', role: 'writer' }),
    })

    expect(res.status).toBe(200)
    expect(await roleOf(EDITOR_ID)).toBe('writer')
  })

  // A role dropped from roles.json can still be held in the database. It grants
  // nothing, and moving the user to a known role is how an admin clears it.
  // MUTATION: weigh a current role the registry doesn't know → 400 INVALID_ROLE.
  it('PATCH a user whose role left the registry to a known role → 200', async () => {
    await db.execute(sql`INSERT INTO roles (name, label, is_system, hierarchy_level, permissions)
                         VALUES ('retired', 'Retired', false, 9, '{}')`)
    try {
      await db.execute(sql`UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'retired') WHERE id = ${EDITOR_ID}`)
      const app = makeApp()
      const token = extractCookie(await login(app, ADMIN_EMAIL, ADMIN_PW), 'auth_token')!

      const res = await authedRequest(app, `/admin/api/users/${EDITOR_ID}`, token, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'editor' }),
      })

      expect(res.status).toBe(200)
      expect(await roleOf(EDITOR_ID)).toBe('editor')
    } finally {
      await db.execute(sql`DELETE FROM users WHERE role_id = (SELECT id FROM roles WHERE name = 'retired')`)
      await db.execute(sql`DELETE FROM roles WHERE name = 'retired'`)
    }
  })

  // #112: an older CLI stored the superuser's email as typed. Login normalizes
  // the email it is given, so it must match stored emails case-insensitively.
  // MUTATION: match the stored email exactly → 401 INVALID_CREDENTIALS.
  it('logs in a user whose email was stored in mixed case', async () => {
    await db.execute(
      sql`INSERT INTO users (id, email, password_hash, role_id, token_version, must_change_password)
          SELECT ${MANAGER_ID}, 'Legacy@Users-Int.test', ${editorHash}, r.id, 0, false
          FROM roles r WHERE r.name = 'admin'`,
    )
    const res = await login(makeApp(), 'legacy@users-int.test', EDITOR_PW)
    expect(res.status).toBe(200)
  })
})
