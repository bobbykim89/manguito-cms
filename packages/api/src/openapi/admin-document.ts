// The admin OpenAPI document (spec docs/v2/openapi-docs.md §5): the admin
// routes the app registers, filtered to the routes the reader's role may call.
//
// Each route's gate is read from its registration (routeGates), never written
// here, so the document cannot disagree with what the route enforces. A route
// whose gate permission the role lacks is left out; an ungated route is kept
// for every role. Conditions a handler checks beyond its gate (publishing, the
// singleton's first save, the role hierarchy) don't hide the route: its 403
// describes them.
//
// Every route answers 401 from the auth middleware and, except
// change-password, 403 PASSWORD_CHANGE_REQUIRED from mustChangePasswordCheck.
// The codes listed per route below are the handler's own
// (routes/admin/{content,media,users}.ts). 500s are server faults and are not
// documented, as in the public document.
import { OpenAPIHono, z, type RouteConfig } from '@hono/zod-openapi'
import type { RouterRoute } from 'hono/types'
import type {
  ParsedContentType,
  ParsedRole,
  ParsedTaxonomyType,
  SchemaRegistry,
} from '@bobbykim/manguito-cms-core'
import { createAdminPaths, type AdminPaths } from '../paths.js'
import { VALID_MEDIA_TYPES } from '../routes/media.js'
import {
  createdUserSchema,
  itemEnvelope,
  listEnvelope,
  mediaItemSchema,
  okEnvelope,
  typeResponseSchema,
  userSchema,
  writeBodySchema,
} from './field-schemas.js'
import {
  adminContentIndexEntry,
  adminTaxonomyIndexEntry,
  errorResponse,
  idParams,
  json,
  listQueryParams,
  pagination,
  toOpenApiPath,
  type Codes,
  type DocumentInput,
  type OpenApiDocument,
  type Responses,
} from './document-parts.js'
import { routeGates, routeKey, type RouteGate } from './route-gates.js'

// Admin routes the document never lists (spec §5): the auth routes, whose
// cookie and token details are deliberately undocumented, the admin panel's
// internal config and schema, and the document itself. Under any admin prefix.
export function adminExcluded(adminPrefix: string): readonly string[] {
  const paths = createAdminPaths(adminPrefix)
  return [
    routeKey('POST', paths.authLogin()),
    routeKey('POST', paths.authRefresh()),
    routeKey('POST', paths.authLogout()),
    routeKey('GET', paths.config()),
    routeKey('GET', paths.schema()),
    routeKey('GET', paths.openapi()),
  ]
}

/** adminExcluded for the default admin prefix, `/admin`. */
export const ADMIN_EXCLUDED: readonly string[] = adminExcluded('/admin')

// ─── Route table ──────────────────────────────────────────────────────────────

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'
type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 422 | 502
type ErrorCodes = Partial<Record<ErrorStatus, readonly string[]>>

type AdminRoute = {
  method: Method
  /** Hono form, from createAdminPaths(). */
  path: string
  tag: string
  summary: string
  request?: RouteConfig['request']
  /** The success responses. */
  ok: Responses
  /** The handler's own error codes; the middleware chain's are added from the gate. */
  errors?: ErrorCodes
  /** Conditions the handler checks beyond the gate, for the 403 text. */
  forbidden?: readonly string[]
  /** A route's own wording for an error status, where the shared one misleads. */
  describe?: Partial<Record<Exclude<ErrorStatus, 403>, string>>
}

const PUBLISHING = 'publishing (`published: true`) also requires `content:edit`'
const FIRST_SAVE = 'the first save also requires `content:create`'
const HIERARCHY =
  'the target user\'s current role, and any role the request gives them, must rank below yours, or the request is refused (`INSUFFICIENT_PRIVILEGE`)'

// INVALID_INCLUDE_FIELD too (ruling R5): the list refuses a non-empty `include`
// with this code (#102), so the parameter is undocumented but the code is listed.
const LIST_400 = ['INVALID_PAGINATION', 'INVALID_SORT_FIELD', 'INVALID_FILTER_FIELD', 'INVALID_FILTER_VALUE', 'INVALID_INCLUDE_FIELD']
const UPLOAD_ERRORS: ErrorCodes = {
  413: ['FILE_TOO_LARGE'],
  415: ['UNSUPPORTED_MIME_TYPE'],
  422: ['VALIDATION_ERROR'],
  502: ['STORAGE_ERROR'],
}

function success(schema: z.ZodType, status: 200 | 201 = 200, description = status === 201 ? 'Created' : 'OK'): Responses {
  return { [status]: { description, content: json(schema) } }
}

function jsonBody(schema: z.ZodType, required = true, description?: string) {
  return { required, ...(description !== undefined && { description }), content: json(schema) }
}

// The admin lists' query surface: the shared list parameters, the published
// filter and free-text search. Not `include`: an admin list returns stored rows
// and refuses it (#102, the api CONTEXT.md's "Admin list row"); its 400 code is
// still listed (LIST_400).
function adminListQuery(type: ParsedContentType | ParsedTaxonomyType) {
  return z.object({
    ...listQueryParams(type),
    published: z.boolean().optional().openapi({ description: 'true lists published items only; false, drafts only.' }),
    search: z.string().optional().openapi({ description: 'Matches text fields (and the slug, where there is one).' }),
  })
}

function contentRoutes(type: ParsedContentType, registry: SchemaRegistry, paths: AdminPaths): AdminRoute[] {
  const collection = paths.contentCollection(type.name)
  const item = paths.contentItem(type.name)
  const tag = type.label
  const row = typeResponseSchema(type, registry, 'admin-row')
  const routes: AdminRoute[] = [
    {
      method: 'get', path: collection, tag, summary: `List ${type.label}`,
      request: { query: adminListQuery(type) },
      ok: success(listEnvelope(row)),
      errors: { 400: LIST_400 },
    },
    {
      method: 'get', path: item, tag, summary: `Get a ${type.label} by id, for editing`,
      request: { params: idParams },
      ok: success(itemEnvelope(typeResponseSchema(type, registry, 'admin-item'))),
      errors: { 404: ['NOT_FOUND'] },
    },
  ]
  if (type.only_one) {
    routes.push(
      {
        method: 'post', path: collection, tag, summary: `Create the ${type.label}`,
        request: { body: jsonBody(writeBodySchema(type, registry, 'create')) },
        ok: success(itemEnvelope(row), 201),
        errors: { 409: ['SINGLETON_ALREADY_EXISTS'], 422: ['VALIDATION_ERROR'] },
        forbidden: [PUBLISHING],
      },
      {
        method: 'put', path: collection, tag, summary: `Save the ${type.label}, creating it on the first save`,
        request: {
          // The first save runs the create path (writeNewItem), which checks
          // required fields; later saves run the update path, which does not.
          body: jsonBody(
            writeBodySchema(type, registry, 'update'),
            true,
            'The first save creates the row, so it must include every required field (422 VALIDATION_ERROR otherwise). Later saves may send any subset.'
          ),
        },
        ok: { ...success(itemEnvelope(row)), ...success(itemEnvelope(row), 201, 'Created by the first save') },
        errors: { 422: ['VALIDATION_ERROR', 'PUBLISH_VALIDATION_ERROR'] },
        forbidden: [PUBLISHING, FIRST_SAVE],
      },
      {
        method: 'patch', path: item, tag, summary: `Update the ${type.label}`,
        request: { params: idParams, body: jsonBody(writeBodySchema(type, registry, 'update')) },
        ok: success(itemEnvelope(row)),
        errors: { 404: ['NOT_FOUND'], 422: ['VALIDATION_ERROR', 'PUBLISH_VALIDATION_ERROR'] },
        forbidden: [PUBLISHING],
      }
    )
  } else {
    routes.push(
      {
        method: 'post', path: collection, tag, summary: `Create a ${type.label}`,
        request: { body: jsonBody(writeBodySchema(type, registry, 'create')) },
        ok: success(itemEnvelope(row), 201),
        errors: { 409: ['SLUG_CONFLICT'], 422: ['VALIDATION_ERROR', 'INVALID_SLUG_FORMAT'] },
        forbidden: [PUBLISHING],
      },
      {
        method: 'patch', path: item, tag, summary: `Update a ${type.label}`,
        request: { params: idParams, body: jsonBody(writeBodySchema(type, registry, 'update')) },
        ok: success(itemEnvelope(row)),
        errors: {
          404: ['NOT_FOUND'],
          409: ['SLUG_CONFLICT'],
          422: ['VALIDATION_ERROR', 'INVALID_SLUG_FORMAT', 'PUBLISH_VALIDATION_ERROR'],
        },
        forbidden: [PUBLISHING],
      }
    )
  }
  routes.push({
    method: 'delete', path: item, tag, summary: `Delete a ${type.label}`,
    request: { params: idParams },
    ok: success(okEnvelope()),
    errors: { 404: ['NOT_FOUND'], 409: ['ITEM_IN_USE'] },
  })
  return routes
}

function taxonomyRoutes(type: ParsedTaxonomyType, registry: SchemaRegistry, paths: AdminPaths): AdminRoute[] {
  const collection = paths.taxonomyCollection(type.name)
  const item = paths.taxonomyItem(type.name)
  const tag = type.label
  const row = typeResponseSchema(type, registry, 'admin-row')
  return [
    {
      method: 'get', path: collection, tag, summary: `List ${type.label}`,
      request: { query: adminListQuery(type) },
      ok: success(listEnvelope(row)),
      errors: { 400: LIST_400 },
    },
    {
      method: 'get', path: item, tag, summary: `Get a ${type.label} by id, for editing`,
      request: { params: idParams },
      ok: success(itemEnvelope(typeResponseSchema(type, registry, 'admin-item'))),
      errors: { 404: ['NOT_FOUND'] },
    },
    {
      method: 'post', path: collection, tag, summary: `Create a ${type.label}`,
      request: { body: jsonBody(writeBodySchema(type, registry, 'create')) },
      ok: success(itemEnvelope(row), 201),
      errors: { 422: ['VALIDATION_ERROR'] },
      forbidden: [PUBLISHING],
    },
    {
      method: 'patch', path: item, tag, summary: `Update a ${type.label}`,
      request: { params: idParams, body: jsonBody(writeBodySchema(type, registry, 'update')) },
      ok: success(itemEnvelope(row)),
      errors: { 404: ['NOT_FOUND'], 422: ['VALIDATION_ERROR', 'PUBLISH_VALIDATION_ERROR'] },
      forbidden: [PUBLISHING],
    },
    {
      method: 'delete', path: item, tag, summary: `Delete a ${type.label}`,
      request: { params: idParams },
      ok: success(okEnvelope()),
      errors: { 404: ['NOT_FOUND'], 409: ['ITEM_IN_USE'] },
    },
  ]
}

const altBody = z.object({ alt: z.string().optional() })

// The confirm body (routes/admin/media.ts): optional, since an image needs
// nothing, but a video or file confirm without a non-blank alt answers 422.
const confirmBody = z.object({
  alt: z.string().optional().openapi({
    description: 'Alt text. Required for a video or file upload, optional for an image. Blank counts as missing.',
  }),
})

// The presigned-url response (routes/admin/media.ts): `method` and `fields`
// only for storages that take a multipart POST.
const presignedUpload = z
  .strictObject({
    upload_url: z.string(),
    media_id: z.string().openapi({ description: 'Signed token to post back to the confirm route.' }),
    expires_at: z.number(),
    method: z.enum(['PUT', 'POST']).optional(),
    fields: z.record(z.string(), z.string()).optional(),
  })
  .openapi('PresignedUpload')

function mediaRoutes(paths: AdminPaths): AdminRoute[] {
  const tag = 'Media'
  const media = mediaItemSchema()
  const upload = (kind: 'image' | 'video' | 'file'): AdminRoute => ({
    method: 'post', path: paths.mediaUpload(kind), tag, summary: `Upload ${kind === 'image' ? 'an' : 'a'} ${kind} through the server`,
    request: {
      body: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: z.object({
              file: z.string().openapi({ format: 'binary' }),
              alt: kind === 'image' ? z.string().optional() : z.string(),
            }),
          },
        },
      },
    },
    ok: success(itemEnvelope(media), 201),
    errors: UPLOAD_ERRORS,
  })
  return [
    {
      method: 'get', path: paths.mediaCollection(), tag, summary: 'List media items',
      request: {
        query: z.object({
          ...pagination,
          type: z.enum([...VALID_MEDIA_TYPES]).optional(),
          orphaned: z.boolean().optional().openapi({ description: 'true lists only media nothing references.' }),
        }),
      },
      ok: success(listEnvelope(media)),
      errors: { 400: ['INVALID_PAGINATION'], 422: ['VALIDATION_ERROR'] },
    },
    {
      method: 'get', path: paths.mediaItem(), tag, summary: 'Get a media item by id',
      request: { params: idParams },
      ok: success(itemEnvelope(media)),
      errors: { 404: ['NOT_FOUND'] },
    },
    upload('image'),
    upload('video'),
    upload('file'),
    {
      method: 'get', path: paths.mediaPresignedUrl(), tag, summary: 'Get a presigned URL to upload straight to storage',
      request: {
        query: z.object({ type: z.enum([...VALID_MEDIA_TYPES]), filename: z.string(), mime_type: z.string() }),
      },
      ok: success(itemEnvelope(presignedUpload)),
      errors: { 415: ['UNSUPPORTED_MIME_TYPE'], 422: ['VALIDATION_ERROR'], 502: ['STORAGE_ERROR'] },
    },
    {
      method: 'post', path: paths.mediaConfirm(), tag, summary: 'Record a presigned upload as a media item',
      request: {
        params: z.object({
          id: z.string().openapi({ description: 'The media_id the presigned-url route returned.' }),
        }),
        body: jsonBody(
          confirmBody,
          false,
          'Optional, but alt is required when the presigned upload was a video or file (422 VALIDATION_ERROR otherwise).'
        ),
      },
      ok: success(itemEnvelope(media), 201),
      errors: { ...UPLOAD_ERRORS, 410: ['PRESIGNED_URL_EXPIRED'] },
    },
    {
      method: 'patch', path: paths.mediaItem(), tag, summary: "Edit a media item's alt text",
      request: { params: idParams, body: jsonBody(altBody) },
      ok: success(itemEnvelope(media)),
      errors: { 404: ['NOT_FOUND'], 422: ['VALIDATION_ERROR'] },
    },
    {
      method: 'delete', path: paths.mediaItem(), tag, summary: 'Delete an unreferenced media item',
      request: { params: idParams },
      ok: success(okEnvelope()),
      errors: { 404: ['NOT_FOUND'], 409: ['MEDIA_IN_USE'] },
    },
  ]
}

function userRoutes(paths: AdminPaths): AdminRoute[] {
  const tag = 'Users'
  return [
    {
      method: 'get', path: paths.users(), tag, summary: 'List users',
      ok: success(itemEnvelope(z.array(userSchema()))),
    },
    {
      method: 'get', path: paths.userItem(), tag, summary: 'Get a user by id',
      request: { params: idParams },
      ok: success(itemEnvelope(userSchema())),
      errors: { 404: ['NOT_FOUND'] },
    },
    {
      method: 'post', path: paths.users(), tag, summary: 'Create a user with a temporary password',
      request: { body: jsonBody(z.object({ email: z.string(), role: z.string() })) },
      ok: success(itemEnvelope(createdUserSchema()), 201),
      errors: { 400: ['INVALID_ROLE'], 409: ['EMAIL_CONFLICT'], 422: ['VALIDATION_ERROR'] },
    },
    {
      method: 'patch', path: paths.userItem(), tag, summary: "Edit a user's email or role",
      request: { params: idParams, body: jsonBody(z.object({ email: z.string(), role: z.string() }).partial()) },
      ok: success(itemEnvelope(userSchema())),
      errors: { 400: ['INVALID_ROLE'], 404: ['NOT_FOUND'], 409: ['EMAIL_CONFLICT'], 422: ['VALIDATION_ERROR'] },
      forbidden: ['changing your own role is refused'],
    },
    {
      method: 'delete', path: paths.userItem(), tag, summary: 'Delete a user',
      request: { params: idParams },
      ok: success(okEnvelope()),
      errors: { 404: ['NOT_FOUND'] },
      forbidden: ['deleting your own account is refused'],
    },
    {
      method: 'post', path: paths.userResetPassword(), tag, summary: "Reset a user's password to a temporary one",
      request: { params: idParams },
      ok: success(itemEnvelope(z.strictObject({ temporary_password: z.string() }))),
      errors: { 404: ['NOT_FOUND'] },
      forbidden: ['resetting your own password here is refused'],
    },
    {
      method: 'post', path: paths.changePassword(), tag, summary: 'Change your own password',
      request: { body: jsonBody(z.object({ current_password: z.string(), new_password: z.string() })) },
      ok: success(okEnvelope()),
      errors: { 401: ['INVALID_CREDENTIALS'], 422: ['VALIDATION_ERROR'] },
      describe: { 401: 'Not authenticated, or the current password is wrong (`INVALID_CREDENTIALS`)' },
    },
  ]
}

// Every admin route spec §5 lists, in document order.
function adminRoutes(registry: SchemaRegistry, paths: AdminPaths): AdminRoute[] {
  const indexes: AdminRoute[] = [
    {
      method: 'get', path: paths.contentIndex(), tag: 'Index', summary: 'List the content types, with item counts',
      ok: success(itemEnvelope(z.array(adminContentIndexEntry))),
    },
    {
      method: 'get', path: paths.taxonomyIndex(), tag: 'Index', summary: 'List the taxonomy types, with item counts',
      ok: success(itemEnvelope(z.array(adminTaxonomyIndexEntry))),
    },
  ]
  return [
    ...indexes,
    ...(Object.values(registry.content_types) as ParsedContentType[]).flatMap((t) => contentRoutes(t, registry, paths)),
    ...(Object.values(registry.taxonomy_types) as ParsedTaxonomyType[]).flatMap((t) => taxonomyRoutes(t, registry, paths)),
    ...mediaRoutes(paths),
    ...userRoutes(paths),
  ]
}

// ─── Errors ───────────────────────────────────────────────────────────────────

const ERROR_DESCRIPTIONS: Record<Exclude<ErrorStatus, 403>, string> = {
  400: 'Invalid request',
  401: 'Not authenticated',
  404: 'Not found',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload too large',
  415: 'Unsupported media type',
  422: 'Validation error',
  502: 'Storage error',
}

const AUTH_CODES = ['UNAUTHORIZED', 'TOKEN_EXPIRED', 'TOKEN_INVALID']

// The route's error codes by status: the middleware chain's (auth, password
// change, gate, hierarchy), then the handler's own, without repeats.
function routeErrors(route: AdminRoute, gate: RouteGate, paths: AdminPaths): ErrorCodes {
  const passwordChecked = route.path !== paths.changePassword()
  const chain: ErrorCodes = {
    401: AUTH_CODES,
    403: [
      ...(gate.permission !== null ? ['INSUFFICIENT_PERMISSION'] : []),
      ...(gate.hierarchy ? ['INSUFFICIENT_PRIVILEGE'] : []),
      ...(passwordChecked ? ['PASSWORD_CHANGE_REQUIRED'] : []),
    ],
    ...(gate.hierarchy && { 400: ['INVALID_ROLE'] }),
  }
  const merged: ErrorCodes = {}
  for (const source of [chain, route.errors ?? {}]) {
    for (const [status, codes] of Object.entries(source) as Array<[`${ErrorStatus}`, readonly string[]]>) {
      const key = Number(status) as ErrorStatus
      merged[key] = [...new Set([...(merged[key] ?? []), ...codes])]
    }
  }
  return merged
}

function forbiddenDescription(route: AdminRoute, gate: RouteGate, paths: AdminPaths): string {
  const conditions = [
    ...(gate.permission !== null ? [`requires \`${gate.permission}\``] : []),
    ...(route.forbidden ?? []),
    ...(gate.hierarchy ? [HIERARCHY] : []),
    ...(route.path !== paths.changePassword()
      ? ['a user who must change their password is refused until they do (`PASSWORD_CHANGE_REQUIRED`)']
      : []),
  ]
  return `Forbidden: ${conditions.join('; ')}`
}

function responses(route: AdminRoute, gate: RouteGate, paths: AdminPaths): Responses {
  const out: Responses = { ...route.ok }
  for (const [status, codes] of Object.entries(routeErrors(route, gate, paths)) as Array<[`${ErrorStatus}`, readonly string[]]>) {
    if (codes.length === 0) continue
    const key = Number(status) as ErrorStatus
    const description = key === 403 ? forbiddenDescription(route, gate, paths) : (route.describe?.[key] ?? ERROR_DESCRIPTIONS[key])
    out[status] = errorResponse(description, codes as Codes)
  }
  return out
}

// ─── Document ─────────────────────────────────────────────────────────────────

export function buildAdminDocument(
  input: DocumentInput & { routes: readonly RouterRoute[] },
  role: ParsedRole
): OpenApiDocument {
  const gates = routeGates(input.routes)
  const paths = createAdminPaths(input.adminPrefix)
  const api = new OpenAPIHono()

  api.openAPIRegistry.registerComponent('securitySchemes', 'cookieAuth', {
    type: 'apiKey',
    in: 'cookie',
    name: 'auth_token',
  })

  for (const route of adminRoutes(input.registry, paths)) {
    const key = routeKey(route.method, route.path)
    const gate = gates.get(key)
    // The table names a route the app does not register: a programmer error,
    // never an expected condition.
    if (gate === undefined) throw new Error(`Admin document lists ${key}, which the app does not register`)
    if (gate.permission !== null && !role.permissions.includes(gate.permission)) continue

    api.openAPIRegistry.registerPath({
      method: route.method,
      path: toOpenApiPath(route.path),
      tags: [route.tag],
      summary: route.summary,
      ...(route.request && { request: route.request }),
      responses: responses(route, gate, paths),
      ...(gate.permission !== null && { 'x-permission': gate.permission }),
    })
  }

  return api.getOpenAPIDocument({
    openapi: '3.0.3',
    info: { title: `${input.name} Admin API`, version: '1.0.0' },
    security: [{ cookieAuth: [] }],
  })
}
