// The pieces the public and admin OpenAPI documents both build from: the
// document types, path conversion, response helpers, the shared query
// parameters, and the type index entries. Each document keeps its own routes
// and error descriptions.
//
// The registry and generator come through OpenAPIHono, whose
// getOpenAPIDocument runs zod-to-openapi's OpenApiGeneratorV3 over its
// registry: `@hono/zod-openapi` does not re-export either class, and the
// package it wraps is not a dependency of `api`.
import { z, type OpenAPIHono, type RouteConfig } from '@hono/zod-openapi'
import type { ParsedContentType, ParsedTaxonomyType, SchemaRegistry } from '@bobbykim/manguito-cms-core'
import { createFieldKeyMap } from '../field-keys.js'
import { PAGINATION, SORTABLE_FIELDS } from '../routes/query-params.js'
import { errorEnvelope } from './field-schemas.js'

export type OpenApiDocument = ReturnType<OpenAPIHono['getOpenAPIDocument']>

export type DocumentInput = {
  registry: SchemaRegistry
  /** Already normalized (normalizePrefix). */
  prefix: string
  /** The admin prefix, already normalized (normalizeAdminPrefix). Absent means `/admin`. */
  adminPrefix?: string
  name: string
  /** Whether list routes carry the rate limiter, so may answer 429. */
  rateLimited: boolean
  /** Declared `returns` schemas of programmatic fields, keyed by resolverKey(schema, field). */
  programmaticReturns?: ReadonlyMap<string, z.ZodType>
}

// Hono's ':param' segments in OpenAPI's '{param}' form. Every documented path
// goes through here.
export function toOpenApiPath(honoPath: string): string {
  return honoPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}')
}

export type Codes = readonly [string, ...string[]]
export type Responses = RouteConfig['responses']

export function json(schema: z.ZodType) {
  return { 'application/json': { schema } }
}

export function errorResponse(description: string, codes: Codes) {
  return { description, content: json(errorEnvelope(codes)) }
}

// ─── Parameters ───────────────────────────────────────────────────────────────

export const pagination = {
  page: z.number().int().min(1).default(PAGINATION.DEFAULT_PAGE),
  per_page: z.number().int().min(1).max(PAGINATION.MAX_PER_PAGE).default(PAGINATION.DEFAULT_PER_PAGE),
}

export const idParams = z.object({ id: z.uuid() })

// One field's filter: a value to match, or bounds to compare against.
const filterValue = z
  .union([z.string(), z.strictObject({ gt: z.string(), gte: z.string(), lt: z.string(), lte: z.string() }).partial()])
  .openapi('FilterValue')

// A content or taxonomy list's pagination, sort and filter parameters, as the
// list handlers read them: live column-backed fields and system fields filter,
// and the SORTABLE_FIELDS among them sort.
export function listQueryParams(type: ParsedContentType | ParsedTaxonomyType) {
  const labels = createFieldKeyMap(type.fields).labels
  const filterable = [...labels, ...type.system_fields.map((f) => f.name)]
  const sortable = [...SORTABLE_FIELDS].filter((f) => filterable.includes(f))
  const filter = z
    .object(Object.fromEntries(filterable.map((f) => [f, filterValue])))
    .partial()
    .optional()
    .openapi({
      param: { style: 'deepObject', explode: true },
      description:
        'filter[field]=value matches a value; filter[field][gt|gte|lt|lte]=value compares. ' +
        'Values must fit the field: a UUID for ids and references, a date or date-time ' +
        'written YYYY-MM-DD[(T| )HH:MM[:SS[.ffffff]]][Z|±HH:MM] for dates, ' +
        'a whole number for integers, a decimal number for floats, true or false for booleans.',
    })
  return {
    ...pagination,
    sort_by: z.enum(sortable as [string, ...string[]]).default('created_at'),
    sort_order: z.enum(['asc', 'desc']).default('asc'),
    filter,
  }
}

// ─── Type index entries ───────────────────────────────────────────────────────

export const contentIndexEntry = z.strictObject({ name: z.string(), label: z.string(), only_one: z.boolean() })
export const taxonomyIndexEntry = z.strictObject({ name: z.string(), label: z.string() })

// The admin index routes add each type's item count (routes/admin/schema.ts).
export const adminContentIndexEntry = contentIndexEntry.extend({ count: z.number().int() })
export const adminTaxonomyIndexEntry = taxonomyIndexEntry.extend({ count: z.number().int() })
