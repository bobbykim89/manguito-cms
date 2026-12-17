import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { getTestDb, seedRoleUsers, testParsedSchema, testRoleUsers } from '@bobbykim/manguito-cms-test-utils'
import { createCmsApp } from '../app'
import { createLocalAdapter } from '../storage/adapters/local'
import { signToken } from '../auth/jwt'

// Media addresses are built on read from the saved storage key and the
// adapter's public_url (docs/adr/api/0016-media-url-built-on-read.md).
const PUBLIC_URL = 'https://cdn.example.com/assets'
const BUILT = `${PUBLIC_URL}/uploads/`

type Media = { id: string; url: string; [k: string]: unknown }

let db: DrizzlePostgresInstance
let dir: string
let app: ReturnType<typeof createCmsApp>['app']
let cookie: string
const seeded: string[] = []

async function admin(method: string, url: string, body?: BodyInit, json?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Cookie: cookie }
  if (json !== undefined) headers['content-type'] = 'application/json'
  return app.request(url, {
    method,
    headers,
    ...(body !== undefined ? { body } : json !== undefined ? { body: JSON.stringify(json) } : {}),
  })
}

async function upload(): Promise<Media> {
  const form = new FormData()
  form.append('file', new File([Buffer.from('fake png content')], 'pic.png', { type: 'image/png' }))
  const res = await admin('POST', '/admin/api/media/image', form)
  expect(res.status).toBe(201)
  const item = ((await res.json()) as { data: Media }).data
  seeded.push(item.id)
  return item
}

async function insertLegacy(url: string): Promise<string> {
  const r = await db.execute(
    sql`INSERT INTO media (type, url, mime_type, file_size) VALUES ('image', ${url}, 'image/png', 1) RETURNING id`
  )
  const id = (r.rows[0] as { id: string }).id
  seeded.push(id)
  return id
}

const stored = async (id: string) =>
  (await db.execute(sql`SELECT storage_key, url FROM media WHERE id = ${id}`)).rows[0] as
    | { storage_key: string | null; url: string }
    | undefined

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  db = await getTestDb()
  await seedRoleUsers(db)
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'media-public-url-'))
  ;({ app } = createCmsApp({
    storage: createLocalAdapter({ upload_dir: dir, public_url: PUBLIC_URL }),
    registry: testParsedSchema,
    db,
  }))
  const user = testRoleUsers.find((u) => u.role === 'admin')!
  cookie = `auth_token=${await signToken({ user_id: user.id, role: user.role, token_version: user.token_version }, 3600)}`
})

afterAll(async () => {
  for (const id of seeded) await db.execute(sql`DELETE FROM media WHERE id = ${id}`)
  await fs.rm(dir, { recursive: true, force: true })
})

describe('media routes build addresses from public_url', () => {
  it('returns the public_url address from the upload and saves the key', async () => {
    // MUTATION: create doesn't write storage_key, or the response carries it.
    const item = await upload()
    expect(item.url.startsWith(`${BUILT}image/`)).toBe(true)
    expect('storage_key' in item).toBe(false)
    const row = await stored(item.id)
    expect(row?.storage_key).toMatch(/^image\/[0-9a-f-]{36}\.png$/)
    expect(row?.url).toBe(item.url)
  })

  it("builds a legacy row's address from its stored default-form url", async () => {
    // MUTATION: findOne skips present; the bucket-era address comes back.
    const id = await insertLegacy('http://localhost:3000/uploads/image/legacy.png')
    const adminRes = await admin('GET', `/admin/api/media/${id}`)
    expect(((await adminRes.json()) as { data: Media }).data.url).toBe(`${BUILT}image/legacy.png`)
    const publicRes = await app.request(`/api/media/${id}`)
    expect(publicRes.status).toBe(200)
    expect(((await publicRes.json()) as { data: Media }).data.url).toBe(`${BUILT}image/legacy.png`)
  })

  it('lists media with built addresses', async () => {
    // MUTATION: findMany skips present.
    const id = await insertLegacy('http://localhost:3000/uploads/image/listed.png')
    const res = await admin('GET', '/admin/api/media?per_page=100')
    const rows = ((await res.json()) as { data: Media[] }).data
    expect(rows.find((m) => m.id === id)?.url).toBe(`${BUILT}image/listed.png`)
    expect(rows.every((m) => !('storage_key' in m))).toBe(true)
  })

  it('updates alt and returns the built address', async () => {
    // MUTATION: update skips present.
    const id = await insertLegacy('http://localhost:3000/uploads/image/alt.png')
    const res = await admin('PATCH', `/admin/api/media/${id}`, undefined, { alt: 'x' })
    expect(res.status).toBe(200)
    const item = ((await res.json()) as { data: Media }).data
    expect(item.url).toBe(`${BUILT}image/alt.png`)
    expect('storage_key' in item).toBe(false)
  })

  it('deletes the file by its saved key under a public_url with a path', async () => {
    // MUTATION: unpack item.url's pathname instead. That yields
    // "assets/uploads/image/…", so the file stays behind.
    const item = await upload()
    const key = (await stored(item.id))!.storage_key!
    expect(existsSync(path.join(dir, key))).toBe(true)
    const res = await admin('DELETE', `/admin/api/media/${item.id}`)
    expect(res.status).toBe(200)
    expect(await stored(item.id)).toBeUndefined()
    expect(existsSync(path.join(dir, key))).toBe(false)
  })

  it('keeps the delete when the stored url gives no key, and logs the address', async () => {
    // MUTATION: answer an error once the row is gone, or delete silently.
    const url = 'http://localhost/uploads/image/x.png'
    const id = await insertLegacy(url)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await admin('DELETE', `/admin/api/media/${id}`)
      expect(res.status).toBe(200)
      expect(await stored(id)).toBeUndefined()
      expect(spy.mock.calls.some((args) => String(args[0]).includes(url))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('embedded media over REST and GraphQL', () => {
  let gqlApp: ReturnType<typeof createCmsApp>['app']
  const slug = 'media-public-url-article'

  beforeAll(async () => {
    ;({ app: gqlApp } = createCmsApp({
      storage: createLocalAdapter({ upload_dir: dir, public_url: PUBLIC_URL }),
      registry: testParsedSchema,
      db,
      graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
    }))
    await db.execute(sql`DELETE FROM content_article WHERE slug = ${slug}`)
  })

  afterAll(async () => {
    await db.execute(sql`DELETE FROM content_article WHERE slug = ${slug}`)
  })

  it('embeds the same public_url address over REST and GraphQL', async () => {
    // MUTATION: the media branch of resolveRelationField skips present (both
    // fail), or createRelationLoaders resolves with another adapter (GraphQL
    // fails alone).
    const mediaId = await insertLegacy('http://localhost:3000/uploads/image/embedded.png')
    const created = await gqlApp.request('/admin/api/content/content--article', {
      method: 'POST',
      headers: { Cookie: cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ slug, title: 'T', body: '<p>b</p>', cover: mediaId, published: true }),
    })
    expect(created.status).toBe(201)

    const expected = `${BUILT}image/embedded.png`
    const rest = await gqlApp.request(`/api/blog/${slug}`)
    expect(rest.status).toBe(200)
    const restCover = ((await rest.json()) as { data: { cover: Media } }).data.cover
    expect(restCover.url).toBe(expected)
    expect('storage_key' in restCover).toBe(false)

    const gql = await gqlApp.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: `{ article(slug: "${slug}") { cover { url } } }` }),
    })
    const body = (await gql.json()) as { data?: { article: { cover: { url: string } } }; errors?: unknown }
    expect(body.errors).toBeUndefined()
    expect(body.data?.article.cover.url).toBe(expected)
  })
})
