// The public OpenAPI document (spec docs/v2/openapi-docs.md §4): every public
// GET route the app registers, unversioned, built from the same path builders
// the routes use. Each route lists exactly the query parameters and error
// codes its handler reads and returns (routes/content.ts, routes/media.ts).
//
// The registry and generator come through OpenAPIHono, whose
// getOpenAPIDocument runs zod-to-openapi's OpenApiGeneratorV3 over its
// registry: `@hono/zod-openapi` does not re-export either class, and the
// package it wraps is not a dependency of `api`.
import { OpenAPIHono, z, type RouteConfig } from '@hono/zod-openapi'
import type { ParsedContentType, ParsedTaxonomyType, SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { createFieldKeyMap } from '../field-keys.js'
import { createPublicPaths, createVersionedPaths } from '../paths.js'
import { PAGINATION, RELATION_FIELD_TYPES, SORTABLE_FIELDS } from '../routes/query-params.js'
import { VALID_MEDIA_TYPES } from '../routes/media.js'
import { errorEnvelope, itemEnvelope, listEnvelope, mediaItemSchema, typeResponseSchema } from './field-schemas.js'

export type OpenApiDocument = ReturnType<OpenAPIHono['getOpenAPIDocument']>

export type DocumentInput = {
  registry: SchemaRegistry
  /** Already normalized (normalizePrefix). */
  prefix: string
  name: string
  /** Whether list routes carry the rate limiter, so may answer 429. */
  rateLimited: boolean
}

// Hono's ':param' segments in OpenAPI's '{param}' form. Every documented path
// goes through here.
export function toOpenApiPath(honoPath: string): string {
  return honoPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}')
}

// ─── Responses ────────────────────────────────────────────────────────────────

type Codes = readonly [string, ...string[]]
type Responses = RouteConfig['responses']

const json = (schema: z.ZodType) => ({ 'application/json': { schema } })

function errorResponse(description: string, codes: Codes) {
  return { description, content: json(errorEnvelope(codes)) }
}

const ERROR_DESCRIPTIONS = {
  400: 'Invalid query parameters',
  404: 'Not found',
  422: 'Validation error',
  429: 'Too many requests',
} as const
type ErrorStatus = Exclude<keyof typeof ERROR_DESCRIPTIONS, 429>

// A route's responses: 200, then its error codes by status. A list route
// carrying the rate limiter adds its 429.
function responses(ok: z.ZodType, errors: Partial<Record<ErrorStatus, Codes>>, rateLimited = false): Responses {
  const out: Responses = { 200: { description: 'OK', content: json(ok) } }
  for (const [status, codes] of Object.entries(errors) as Array<[`${ErrorStatus}`, Codes]>) {
    out[status] = errorResponse(ERROR_DESCRIPTIONS[Number(status) as ErrorStatus], codes)
  }
  if (rateLimited) out[429] = errorResponse(ERROR_DESCRIPTIONS[429], ['RATE_LIMITED'])
  return out
}

// ─── Parameters ───────────────────────────────────────────────────────────────

const pagination = {
  page: z.number().int().min(1).default(PAGINATION.DEFAULT_PAGE),
  per_page: z.number().int().min(1).max(PAGINATION.MAX_PER_PAGE).default(PAGINATION.DEFAULT_PER_PAGE),
}

// One field's filter: a value to match, or bounds to compare against.
const filterValue = z
  .union([z.string(), z.strictObject({ gt: z.string(), gte: z.string(), lt: z.string(), lte: z.string() }).partial()])
  .openapi('FilterValue')

// The content list's own query surface, as its handler builds it for the
// unversioned pass: live column-backed fields and system fields filter, the
// SORTABLE_FIELDS among them sort, and live relation fields include.
function contentListQuery(type: ParsedContentType) {
  const labels = createFieldKeyMap(type.fields).labels
  const filterable = [...labels, ...type.system_fields.map((f) => f.name)]
  const sortable = [...SORTABLE_FIELDS].filter((f) => filterable.includes(f))
  const filter = z
    .object(Object.fromEntries(filterable.map((f) => [f, filterValue])))
    .partial()
    .optional()
    .openapi({
      param: { style: 'deepObject', explode: true },
      description: 'filter[field]=value matches a value; filter[field][gt|gte|lt|lte]=value compares.',
    })
  return z.object({
    ...pagination,
    include: includeParam(type),
    sort_by: z.enum(sortable as [string, ...string[]]).default('created_at'),
    sort_order: z.enum(['asc', 'desc']).default('asc'),
    filter,
  })
}

function includeParam(type: ParsedContentType) {
  const relations = type.fields.filter((f) => f.removed !== true && RELATION_FIELD_TYPES.has(f.field_type)).map((f) => f.name)
  return z
    .string()
    .optional()
    .openapi({ description: `Comma-separated relation fields to expand: ${relations.join(', ') || 'none'}.` })
}

const slugParams = z.object({ slug: z.string() })
const idParams = z.object({ id: z.uuid() })

// ─── Document ─────────────────────────────────────────────────────────────────

const contentIndexEntry = z.strictObject({ name: z.string(), label: z.string(), only_one: z.boolean() })
const taxonomyIndexEntry = z.strictObject({ name: z.string(), label: z.string() })

export function buildPublicDocument(input: DocumentInput): OpenApiDocument {
  const { registry, prefix, rateLimited } = input
  const paths = createVersionedPaths(prefix, null)
  const fixed = createPublicPaths(prefix)
  const api = new OpenAPIHono()

  const get = (path: string, tag: string, summary: string, rest: Pick<RouteConfig, 'request' | 'responses'>) =>
    api.openAPIRegistry.registerPath({ method: 'get', path: toOpenApiPath(path), tags: [tag], summary, ...rest })

  get(paths.collection('content'), 'Index', 'List the content types', {
    responses: responses(itemEnvelope(z.array(contentIndexEntry)), {}, rateLimited),
  })
  get(paths.collection('taxonomy'), 'Index', 'List the taxonomy types', {
    responses: responses(itemEnvelope(z.array(taxonomyIndexEntry)), {}, rateLimited),
  })

  for (const type of Object.values(registry.content_types) as ParsedContentType[]) {
    const base = type.default_base_path
    const item = itemEnvelope(typeResponseSchema(type, registry, 'public-item'))
    if (type.only_one) {
      get(paths.collection(base), type.label, `Get the ${type.label}`, {
        responses: responses(item, { 404: ['NOT_FOUND'] }),
      })
      continue
    }
    get(paths.collection(base), type.label, `List published ${type.label}`, {
      request: { query: contentListQuery(type) },
      responses: responses(
        listEnvelope(typeResponseSchema(type, registry, 'public-list')),
        { 400: ['INVALID_PAGINATION', 'INVALID_SORT_FIELD', 'INVALID_FILTER_FIELD', 'INVALID_INCLUDE_FIELD'] },
        rateLimited
      ),
    })
    get(paths.item(base), type.label, `Get a published ${type.label} by slug`, {
      request: { params: slugParams, query: z.object({ include: includeParam(type) }) },
      responses: responses(item, { 400: ['INVALID_INCLUDE_FIELD'], 404: ['SLUG_NOT_FOUND'] }),
    })
  }

  for (const type of Object.values(registry.taxonomy_types) as ParsedTaxonomyType[]) {
    get(paths.taxonomyCollection(type.name), type.label, `List published ${type.label}`, {
      request: { query: z.object(pagination) },
      responses: responses(
        listEnvelope(typeResponseSchema(type, registry, 'public-list')),
        { 400: ['INVALID_PAGINATION'] },
        rateLimited
      ),
    })
    get(paths.taxonomyItem(type.name), type.label, `Get a published ${type.label} by id`, {
      request: { params: idParams },
      responses: responses(itemEnvelope(typeResponseSchema(type, registry, 'public-item')), { 404: ['NOT_FOUND'] }),
    })
  }

  get(fixed.mediaCollection(), 'Media', 'List media items', {
    request: { query: z.object({ ...pagination, type: z.enum([...VALID_MEDIA_TYPES]).optional() }) },
    responses: responses(
      listEnvelope(mediaItemSchema()),
      { 400: ['INVALID_PAGINATION'], 422: ['VALIDATION_ERROR'] },
      rateLimited
    ),
  })
  get(fixed.mediaItem(), 'Media', 'Get a media item by id', {
    request: { params: idParams },
    responses: responses(itemEnvelope(mediaItemSchema()), { 404: ['NOT_FOUND'] }),
  })

  return api.getOpenAPIDocument({
    openapi: '3.0.3',
    info: { title: `${input.name} Public API`, version: '1.0.0' },
  })
}
