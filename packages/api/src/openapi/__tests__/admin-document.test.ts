import { describe, it, expect, beforeAll } from 'vitest'
import type { RouterRoute } from 'hono/types'
import type { ParsedRole } from '@bobbykim/manguito-cms-core'
import { getTestDb, testParsedSchema } from '@bobbykim/manguito-cms-test-utils'
import { createCmsApp } from '../../app'
import { createLocalAdapter } from '../../storage/adapters/local'
import { ADMIN_EXCLUDED, adminExcluded, buildAdminDocument } from '../admin-document'
import type { DocumentInput, OpenApiDocument } from '../document-parts'
import { buildPublicDocument } from '../public-document'
import { makeOpenApiFixture, makeTombstoneFixture } from './openapi.fixture'

// The admin document (spec §5), built from the routes a real app registers:
// registration runs no query, so the app needs a db handle but no rows.

const fx = makeOpenApiFixture('oaad')
const input: DocumentInput = { registry: fx.registry, prefix: '/api', name: 'Test CMS', rateLimited: false }

let routes: readonly RouterRoute[]

beforeAll(async () => {
  process.env['AUTH_SECRET'] ??= 'test-secret'
  const db = await getTestDb()
  routes = createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers }).app.routes
}, 30_000)

const role = (name: string): ParsedRole => testParsedSchema.roles.roles.find((r) => r.name === name)!
const custom = (name: string, permissions: ParsedRole['permissions']): ParsedRole => ({
  name, label: name, is_system: false, hierarchy_level: 3, permissions,
})
const build = (r: ParsedRole, rs: readonly RouterRoute[] = routes) => buildAdminDocument({ ...input, routes: rs }, r)

type Schema = Record<string, unknown> & { $ref?: string; properties?: Record<string, Schema>; items?: Schema; enum?: string[] }
type Operation = {
  'x-permission'?: string
  parameters?: Array<{ name: string; in: string; schema?: Record<string, unknown> }>
  requestBody?: { required?: boolean; description?: string; content: Record<string, { schema: Schema }> }
  responses: Record<string, { description: string; content?: Record<string, { schema: Schema }> }>
}
type PathItem = Record<string, Operation>

const pathsOf = (doc: OpenApiDocument) => doc.paths as Record<string, PathItem>
const op = (doc: OpenApiDocument, method: string, path: string) => pathsOf(doc)[path]?.[method]
// Every operation as 'METHOD /path', sorted.
const operations = (doc: OpenApiDocument) =>
  Object.entries(pathsOf(doc))
    .flatMap(([path, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${path}`))
    .sort()

const post = `/admin/api/content/${fx.names.post}`
const about = `/admin/api/content/${fx.names.about}`
const tag = `/admin/api/taxonomy/${fx.names.tag}`

// Every route spec §5 lists, for this fixture.
const ALL_ROUTES = [
  'GET /admin/api/content',
  'GET /admin/api/taxonomy',
  `GET ${post}`, `POST ${post}`, `GET ${post}/{id}`, `PATCH ${post}/{id}`, `DELETE ${post}/{id}`,
  `GET ${about}`, `POST ${about}`, `PUT ${about}`, `GET ${about}/{id}`, `PATCH ${about}/{id}`, `DELETE ${about}/{id}`,
  `GET ${tag}`, `POST ${tag}`, `GET ${tag}/{id}`, `PATCH ${tag}/{id}`, `DELETE ${tag}/{id}`,
  'GET /admin/api/media', 'GET /admin/api/media/{id}', 'PATCH /admin/api/media/{id}', 'DELETE /admin/api/media/{id}',
  'POST /admin/api/media/image', 'POST /admin/api/media/video', 'POST /admin/api/media/file',
  'GET /admin/api/media/presigned-url', 'POST /admin/api/media/confirm/{id}',
  'GET /admin/api/users', 'POST /admin/api/users', 'GET /admin/api/users/{id}', 'PATCH /admin/api/users/{id}',
  'DELETE /admin/api/users/{id}', 'POST /admin/api/users/{id}/reset-password', 'POST /admin/api/users/change-password',
].sort()

const UNGATED = ['GET /admin/api/content', 'GET /admin/api/taxonomy', 'POST /admin/api/users/change-password'].sort()

// The `code` enum of one error response, sorted.
function codes(o: Operation, status: string): string[] | undefined {
  const schema = o.responses[status]?.content?.['application/json']?.schema
  return schema?.properties?.['error']?.properties?.['code']?.enum?.slice().sort()
}

// A route's error responses as { status: sorted codes }.
function errorMap(o: Operation): Record<string, string[] | undefined> {
  return Object.fromEntries(
    Object.keys(o.responses)
      .filter((s) => Number(s) >= 400)
      .map((s) => [s, codes(o, s)])
  )
}

// The component a success response's `data` names, or its list items name.
function dataRef(o: Operation, status: string): string | undefined {
  const data = o.responses[status]?.content?.['application/json']?.schema.properties?.['data']
  return (data?.$ref ?? data?.items?.$ref)?.replace('#/components/schemas/', '')
}

describe('buildAdminDocument: role filtering', () => {
  it('documents every admin route for the admin role', () => {
    // MUTATION: forget the singleton PUT (the route bug #68 named). It is
    // then missing here and in the spot-check below.
    const doc = build(role('admin'))
    expect(operations(doc)).toEqual(ALL_ROUTES)
    expect(op(doc, 'put', about)).toBeDefined()
    expect(op(doc, 'delete', `${about}/{id}`)).toBeDefined()
    expect(op(doc, 'post', '/admin/api/users/{id}/reset-password')).toBeDefined()
    expect(op(doc, 'post', '/admin/api/media/confirm/{id}')).toBeDefined()
  })

  it('leaves out every route the viewer lacks the gate for', () => {
    // MUTATION: ignore role.permissions (keep every route). The user routes
    // and the content writes then appear.
    const doc = build(role('viewer'))
    const paths = Object.keys(pathsOf(doc))
    expect(paths.filter((p) => p.startsWith('/admin/api/users'))).toEqual(['/admin/api/users/change-password'])
    for (const path of paths.filter((p) => p.startsWith('/admin/api/content/') || p.startsWith('/admin/api/taxonomy/'))) {
      expect(Object.keys(pathsOf(doc)[path]!), path).toEqual(['get'])
    }
    expect(op(doc, 'post', '/admin/api/users/change-password')).toBeDefined()
    expect(op(doc, 'get', '/admin/api/content')).toBeDefined()
    expect(op(doc, 'get', '/admin/api/taxonomy')).toBeDefined()
  })

  it('shows a create-without-edit role the content POST, with the publishing rule', () => {
    // MUTATION: drop the publishing note from the content POST's 403.
    const doc = build(custom('drafter', ['content:read', 'content:create']))
    const create = op(doc, 'post', post)!
    expect(create).toBeDefined()
    expect(create.responses['403']!.description).toContain('`content:edit`')
    expect(create.responses['403']!.description).toContain('`published: true`')
    expect(op(doc, 'patch', `${post}/{id}`)).toBeUndefined()
  })

  it('gives a role with no permissions exactly the ungated routes (Review Focus 3)', () => {
    // MUTATION: keep a route only when role.permissions holds its gate, so a
    // null gate hides the route. The three ungated routes then disappear.
    expect(operations(build(custom('nobody', [])))).toEqual(UNGATED)
  })

  it('records each gated route\'s permission on the operation', () => {
    // MUTATION: record a fixed 'content:read' instead of the route's gate.
    // The content POST then reads content:read.
    const doc = build(role('admin'))
    expect(op(doc, 'post', post)!['x-permission']).toBe('content:create')
    expect(op(doc, 'put', about)!['x-permission']).toBe('content:edit')
    expect(op(doc, 'delete', '/admin/api/media/{id}')!['x-permission']).toBe('media:delete')
    expect(op(doc, 'post', '/admin/api/users/change-password')!['x-permission']).toBeUndefined()
  })

  it('throws when a documented route is not registered', () => {
    // MUTATION: skip a route with no gate entry instead of throwing. The
    // singleton PUT then silently drops out of the document.
    const withoutPut = routes.filter((r) => !(r.method === 'PUT' && r.path === `/admin/api/content/${fx.names.about}`))
    expect(() => build(role('admin'), withoutPut)).toThrow(`PUT /admin/api/content/${fx.names.about}`)
  })
})

describe('buildAdminDocument: what each route documents', () => {
  const AUTH = ['TOKEN_EXPIRED', 'TOKEN_INVALID', 'UNAUTHORIZED']
  // INVALID_INCLUDE_FIELD although include is undocumented (ruling R5).
  const LIST_400 = ['INVALID_FILTER_FIELD', 'INVALID_FILTER_VALUE', 'INVALID_INCLUDE_FIELD', 'INVALID_PAGINATION', 'INVALID_SORT_FIELD']
  const UPLOAD = { 413: ['FILE_TOO_LARGE'], 415: ['UNSUPPORTED_MIME_TYPE'], 422: ['VALIDATION_ERROR'], 502: ['STORAGE_ERROR'] }
  const open = { 401: AUTH, 403: ['PASSWORD_CHANGE_REQUIRED'] }
  const gated = (errors: Record<number, string[]> = {}) => ({
    401: AUTH, 403: ['INSUFFICIENT_PERMISSION', 'PASSWORD_CHANGE_REQUIRED'], ...errors,
  })
  const ranked = (errors: Record<number, string[]> = {}) => ({
    400: ['INVALID_ROLE'], 401: AUTH, 403: ['INSUFFICIENT_PERMISSION', 'INSUFFICIENT_PRIVILEGE', 'PASSWORD_CHANGE_REQUIRED'], ...errors,
  })

  // Every error response each route documents, exactly (codes sorted): the
  // auth chain's, the gate's, and the handler's own.
  const ERRORS: Record<string, Record<number, string[]>> = {
    'GET /admin/api/content': open,
    'GET /admin/api/taxonomy': open,
    [`GET ${post}`]: gated({ 400: LIST_400 }),
    [`POST ${post}`]: gated({ 409: ['SLUG_CONFLICT'], 422: ['INVALID_SLUG_FORMAT', 'VALIDATION_ERROR'] }),
    [`GET ${post}/{id}`]: gated({ 404: ['NOT_FOUND'] }),
    [`PATCH ${post}/{id}`]: gated({
      404: ['NOT_FOUND'], 409: ['SLUG_CONFLICT'], 422: ['INVALID_SLUG_FORMAT', 'PUBLISH_VALIDATION_ERROR', 'VALIDATION_ERROR'],
    }),
    [`DELETE ${post}/{id}`]: gated({ 404: ['NOT_FOUND'], 409: ['ITEM_IN_USE'] }),
    [`GET ${about}`]: gated({ 400: LIST_400 }),
    [`POST ${about}`]: gated({ 409: ['SINGLETON_ALREADY_EXISTS'], 422: ['VALIDATION_ERROR'] }),
    [`PUT ${about}`]: gated({ 422: ['PUBLISH_VALIDATION_ERROR', 'VALIDATION_ERROR'] }),
    [`GET ${about}/{id}`]: gated({ 404: ['NOT_FOUND'] }),
    [`PATCH ${about}/{id}`]: gated({ 404: ['NOT_FOUND'], 422: ['PUBLISH_VALIDATION_ERROR', 'VALIDATION_ERROR'] }),
    [`DELETE ${about}/{id}`]: gated({ 404: ['NOT_FOUND'], 409: ['ITEM_IN_USE'] }),
    [`GET ${tag}`]: gated({ 400: LIST_400 }),
    [`POST ${tag}`]: gated({ 422: ['VALIDATION_ERROR'] }),
    [`GET ${tag}/{id}`]: gated({ 404: ['NOT_FOUND'] }),
    [`PATCH ${tag}/{id}`]: gated({ 404: ['NOT_FOUND'], 422: ['PUBLISH_VALIDATION_ERROR', 'VALIDATION_ERROR'] }),
    [`DELETE ${tag}/{id}`]: gated({ 404: ['NOT_FOUND'], 409: ['ITEM_IN_USE'] }),
    'GET /admin/api/media': gated({ 400: ['INVALID_PAGINATION'], 422: ['VALIDATION_ERROR'] }),
    'GET /admin/api/media/{id}': gated({ 404: ['NOT_FOUND'] }),
    'PATCH /admin/api/media/{id}': gated({ 404: ['NOT_FOUND'], 422: ['VALIDATION_ERROR'] }),
    'DELETE /admin/api/media/{id}': gated({ 404: ['NOT_FOUND'], 409: ['MEDIA_IN_USE'] }),
    'POST /admin/api/media/image': gated(UPLOAD),
    'POST /admin/api/media/video': gated(UPLOAD),
    'POST /admin/api/media/file': gated(UPLOAD),
    'GET /admin/api/media/presigned-url': gated({ 415: ['UNSUPPORTED_MIME_TYPE'], 422: ['VALIDATION_ERROR'], 502: ['STORAGE_ERROR'] }),
    'POST /admin/api/media/confirm/{id}': gated({ ...UPLOAD, 410: ['PRESIGNED_URL_EXPIRED'] }),
    'GET /admin/api/users': gated(),
    'GET /admin/api/users/{id}': gated({ 404: ['NOT_FOUND'] }),
    'POST /admin/api/users': ranked({ 409: ['EMAIL_CONFLICT'], 422: ['VALIDATION_ERROR'] }),
    'PATCH /admin/api/users/{id}': ranked({ 404: ['NOT_FOUND'], 409: ['EMAIL_CONFLICT'], 422: ['VALIDATION_ERROR'] }),
    'DELETE /admin/api/users/{id}': ranked({ 404: ['NOT_FOUND'] }),
    'POST /admin/api/users/{id}/reset-password': ranked({ 404: ['NOT_FOUND'] }),
    'POST /admin/api/users/change-password': { 401: [...AUTH, 'INVALID_CREDENTIALS'].sort(), 422: ['VALIDATION_ERROR'] },
  }

  it("lists each route's error codes exactly", () => {
    // MUTATION: drop SLUG_CONFLICT from the collection POST; or document
    // PASSWORD_CHANGE_REQUIRED on change-password; or leave INSUFFICIENT_PRIVILEGE
    // off the hierarchy-checked routes; or drop INVALID_INCLUDE_FIELD from the
    // admin lists (R5).
    const doc = build(role('admin'))
    expect(Object.keys(ERRORS).sort()).toEqual(operations(doc))
    for (const [route, errors] of Object.entries(ERRORS)) {
      const [method, path] = route.split(' ') as [string, string]
      expect(errorMap(op(doc, method.toLowerCase(), path)!), route).toEqual(errors)
    }
  })

  it('names the #68 codes on the routes that return them', () => {
    // MUTATION: drop SLUG_CONFLICT from the collection POST.
    const doc = build(role('admin'))
    expect(codes(op(doc, 'post', post)!, '409')).toContain('SLUG_CONFLICT')
    expect(codes(op(doc, 'delete', `${about}/{id}`)!, '409')).toContain('ITEM_IN_USE')
    expect(codes(op(doc, 'post', about)!, '409')).toContain('SINGLETON_ALREADY_EXISTS')
  })

  it("describes each route's in-handler 403 conditions", () => {
    // MUTATION: drop the first-save note from the singleton PUT; or the
    // hierarchy note from the user routes.
    const doc = build(role('admin'))
    const forbidden = (method: string, path: string) => op(doc, method, path)!.responses['403']!.description
    expect(forbidden('put', about)).toContain('the first save also requires `content:create`')
    for (const [method, path] of [['post', post], ['patch', `${post}/{id}`], ['put', about], ['post', tag], ['patch', `${tag}/{id}`]] as const) {
      expect(forbidden(method, path), `${method} ${path}`).toContain('publishing (`published: true`) also requires `content:edit`')
    }
    expect(forbidden('get', post)).not.toContain('publishing')
    for (const [method, path] of [['post', '/admin/api/users'], ['patch', '/admin/api/users/{id}'], ['delete', '/admin/api/users/{id}']] as const) {
      expect(forbidden(method, path), `${method} ${path}`).toContain('(`INSUFFICIENT_PRIVILEGE`)')
    }
    expect(forbidden('get', '/admin/api/users')).not.toContain('INSUFFICIENT_PRIVILEGE')
    expect(forbidden('get', post)).toContain('requires `content:read`')
  })

  it("describes change-password's 401 as also covering a wrong current password", () => {
    // MUTATION: give change-password the shared 401 text. INVALID_CREDENTIALS
    // then reads as "Not authenticated".
    const doc = build(role('admin'))
    expect(op(doc, 'post', '/admin/api/users/change-password')!.responses['401']!.description).toBe(
      'Not authenticated, or the current password is wrong (`INVALID_CREDENTIALS`)'
    )
    expect(op(doc, 'get', post)!.responses['401']!.description).toBe('Not authenticated')
  })

  it("says the singleton PUT's first save needs every required field", () => {
    // MUTATION: drop the PUT body's description. A client then cannot tell
    // why a partial first save is refused with 422.
    const doc = build(role('admin'))
    const description = op(doc, 'put', about)!.requestBody!.description
    expect(description).toContain('first save creates the row')
    expect(description).toContain('every required field')
    expect(description).toContain('Later saves may send any subset')
  })

  it('says the presigned confirm needs alt for a video or file upload, and lists its 422', () => {
    // MUTATION: give the confirm route the shared optional alt body with no
    // description. The body then reads as optional everywhere, though the
    // handler refuses a video or file confirm without alt (422).
    const doc = build(role('admin'))
    const confirm = op(doc, 'post', '/admin/api/media/confirm/{id}')!
    expect(confirm.requestBody!.required).toBe(false)
    expect(confirm.requestBody!.description).toContain('required when the presigned upload was a video or file')
    const alt = confirm.requestBody!.content['application/json']!.schema.properties!['alt']!
    expect(alt['description']).toContain('Required for a video or file upload')
    expect(codes(confirm, '422')).toEqual(['VALIDATION_ERROR'])
    // The alt edit route keeps its own, unconditional body.
    const patch = op(doc, 'patch', '/admin/api/media/{id}')!.requestBody!
    expect(patch.description).toBeUndefined()
    expect(patch.content['application/json']!.schema.properties!['alt']).not.toHaveProperty('description')
  })

  it('documents the cookie security scheme for the whole document', () => {
    // MUTATION: leave the document-level `security` out.
    const doc = build(role('admin'))
    expect(doc.components?.securitySchemes?.['cookieAuth']).toEqual({ type: 'apiKey', in: 'cookie', name: 'auth_token' })
    expect(doc.security).toEqual([{ cookieAuth: [] }])
    expect(doc.info).toEqual({ title: 'Test CMS Admin API', version: '1.0.0' })
  })

  it('leaves out auth, config, schema and the document itself', () => {
    // MUTATION: document POST /admin/api/auth/login.
    const paths = Object.keys(pathsOf(build(role('admin'))))
    expect(paths.some((p) => p.startsWith('/admin/api/auth'))).toBe(false)
    for (const excluded of ['/admin/api/config', '/admin/api/schema', '/admin/api/openapi.json']) {
      expect(paths, excluded).not.toContain(excluded)
    }
    expect([...ADMIN_EXCLUDED].sort()).toEqual([
      'GET /admin/api/config',
      'GET /admin/api/openapi.json',
      'GET /admin/api/schema',
      'POST /admin/api/auth/login',
      'POST /admin/api/auth/logout',
      'POST /admin/api/auth/refresh',
    ])
  })

  it('gives each route only the query and path parameters its handler reads', () => {
    // MUTATION: reuse the public content list parameters. The admin lists
    // then offer include.
    const doc = build(role('admin'))
    const names = (method: string, path: string) => (op(doc, method, path)!.parameters ?? []).map((p) => p.name).sort()
    const LIST = ['filter', 'page', 'per_page', 'published', 'search', 'sort_by', 'sort_order']
    expect(names('get', post)).toEqual(LIST)
    expect(names('get', about)).toEqual(LIST)
    expect(names('get', tag)).toEqual(LIST)
    expect(names('get', '/admin/api/media')).toEqual(['orphaned', 'page', 'per_page', 'type'])
    expect(names('get', '/admin/api/media/presigned-url')).toEqual(['filename', 'mime_type', 'type'])
    expect(names('get', '/admin/api/users')).toEqual([])
    expect(names('post', '/admin/api/users/{id}/reset-password')).toEqual(['id'])
  })

  it('types ids as UUIDs, except the confirm token', () => {
    // MUTATION: document the confirm route's id as a uuid. It is the signed
    // media_id token the presigned-url route returns.
    const doc = build(role('admin'))
    const param = (method: string, path: string) => op(doc, method, path)!.parameters!.find((p) => p.name === 'id')!.schema
    expect(param('get', `${post}/{id}`)).toMatchObject({ type: 'string', format: 'uuid' })
    expect(param('delete', '/admin/api/users/{id}')).toMatchObject({ type: 'string', format: 'uuid' })
    expect(param('post', '/admin/api/media/confirm/{id}')).toEqual({ type: 'string', description: expect.any(String) })
  })

  it('documents writes as the stored row and reads in their own shapes', () => {
    // MUTATION: document a write response as admin-item (Task 5 showed the
    // API returns the stored row).
    const doc = build(role('admin'))
    expect(dataRef(op(doc, 'get', post)!, '200')).toBe(`${fx.names.post}.admin-row`)
    expect(dataRef(op(doc, 'get', `${post}/{id}`)!, '200')).toBe(`${fx.names.post}.admin-item`)
    expect(dataRef(op(doc, 'post', post)!, '201')).toBe(`${fx.names.post}.admin-row`)
    expect(dataRef(op(doc, 'patch', `${post}/{id}`)!, '200')).toBe(`${fx.names.post}.admin-row`)
    expect(dataRef(op(doc, 'post', tag)!, '201')).toBe(`${fx.names.tag}.admin-row`)
    // The singleton PUT creates on first save (201) and updates after (200).
    expect(dataRef(op(doc, 'put', about)!, '200')).toBe(`${fx.names.about}.admin-row`)
    expect(dataRef(op(doc, 'put', about)!, '201')).toBe(`${fx.names.about}.admin-row`)
    expect(op(doc, 'post', post)!.responses['200']).toBeUndefined()
  })

  it('takes the create body on POST and the update body on PATCH and PUT', () => {
    // MUTATION: give the singleton PUT the create body. A later save would
    // then have to resend every required field.
    const doc = build(role('admin'))
    const body = (method: string, path: string) =>
      op(doc, method, path)!.requestBody!.content['application/json']!.schema.$ref?.replace('#/components/schemas/', '')
    expect(body('post', post)).toBe(`${fx.names.post}.create`)
    expect(body('patch', `${post}/{id}`)).toBe(`${fx.names.post}.update`)
    expect(body('post', about)).toBe(`${fx.names.about}.create`)
    expect(body('put', about)).toBe(`${fx.names.about}.update`)
    expect(body('post', tag)).toBe(`${fx.names.tag}.create`)
    const upload = op(doc, 'post', '/admin/api/media/image')!.requestBody!.content
    expect(Object.keys(upload)).toEqual(['multipart/form-data'])
  })
})

describe('tombstoned fields in the documents (spec §8 test 5)', () => {
  // MUTATION: build listQueryParams' filter keys from `type.fields` instead of
  // createFieldKeyMap(...).labels. Both documents then offer a filter on each
  // removed field.
  // MUTATION: drop the `removed` check from the public includeParam. The
  // include description then names the removed reference.
  it('name no removed field anywhere in the public or the admin document', async () => {
    const { registry, removed } = makeTombstoneFixture('oaad')
    const db = await getTestDb()
    const tombRoutes = createCmsApp({ registry, db, storage: createLocalAdapter() }).app.routes
    const tombInput: DocumentInput = { ...input, registry }
    const docs = {
      public: JSON.stringify(buildPublicDocument(tombInput)),
      admin: JSON.stringify(buildAdminDocument({ ...tombInput, routes: tombRoutes }, role('admin'))),
    }
    for (const [which, text] of Object.entries(docs)) {
      // The type itself is documented, so an absence below means something.
      expect(text, which).toContain('"title"')
      for (const name of removed) expect(text, `${which}: ${name}`).not.toContain(name)
    }
  })
})

describe('admin document under a custom admin prefix', () => {
  let dashRoutes: readonly RouterRoute[]

  beforeAll(async () => {
    const db = await getTestDb()
    dashRoutes = createCmsApp({
      registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers, adminPrefix: '/dashboard',
    }).app.routes
  }, 30_000)

  const dashBuild = (r: ParsedRole) => buildAdminDocument({ ...input, adminPrefix: '/dashboard', routes: dashRoutes }, r)

  it('is the default document with every path under /dashboard/api, gates and exclusions included', () => {
    // MUTATION: keep admin-document.ts's module-level createAdminPaths(). The
    // document then lists /admin/api paths, which match none of the app's gates.
    for (const r of [role('admin'), role('viewer'), custom('nobody', [])]) {
      expect(JSON.stringify(dashBuild(r)), r.name).toBe(
        JSON.stringify(build(r)).replaceAll('/admin/api/', '/dashboard/api/'),
      )
    }
    expect(Object.keys(pathsOf(dashBuild(role('admin')))).every((p) => p.startsWith('/dashboard/api/'))).toBe(true)
  })

  it('leaves out auth, config, schema and the document itself', () => {
    // MUTATION: build the exclusion list from the default prefix only.
    const paths = Object.keys(pathsOf(dashBuild(role('admin'))))
    expect(paths.some((p) => p.startsWith('/dashboard/api/auth'))).toBe(false)
    for (const excluded of ['/dashboard/api/config', '/dashboard/api/schema', '/dashboard/api/openapi.json']) {
      expect(paths, excluded).not.toContain(excluded)
    }
    expect([...adminExcluded('/dashboard')].sort()).toEqual(
      [...ADMIN_EXCLUDED].map((k) => k.replace('/admin/api/', '/dashboard/api/')).sort(),
    )
  })
})

