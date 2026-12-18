// Zod schemas for the OpenAPI documents: one per type and response shape, the
// request bodies, and the response envelopes (spec docs/v2/openapi-docs.md §6).
//
// The scalar, nullability and cardinality rules are the ones the removed routes
// codegen used, returned as Zod values instead of source text. Relation fields
// depend on the shape a route returns:
//
//   surface      media         paragraph              reference                    programmatic
//   public       media object  id(s) | included rows  id(s) | included rows (*)  optional
//   row          id            absent                 id ('one'), absent ('many')  absent
//   admin-item   id            admin rows             id(s)                        absent
//   body         id            input objects          id(s)                        absent
//
// (*) a 'one' reference expanded through `include` is null when its target is
// unpublished, whatever `required` says: public reads skip unpublished targets.
//
// "row" is a row as the table stores it (SELECT * or RETURNING *). Three
// responses serve one: the admin list, the admin write responses, and every
// row a public route expands through `include`. A paragraph or many-to-many
// field has no column, so a stored row never carries it; its other relations
// stay ids. That is also what stops a self-referencing type from expanding
// forever.
//
// Every row carries its table's system columns (type.system_fields), so
// content rows include base_path_id, and singletons their slug. Timestamps and
// decimals are served as Postgres prints them: both drivers return them as
// text (drizzle sets those type parsers to identity), so a timestamp reads
// `2026-01-02 03:04:05.123456` (no time zone) and a float field `4.5` as a
// string.
import { z } from '@hono/zod-openapi'
import { relationCardinality } from '@bobbykim/manguito-cms-core'
import type {
  ParsedContentType,
  ParsedField,
  ParsedParagraphType,
  ParsedTaxonomyType,
  SchemaRegistry,
  SystemField,
} from '@bobbykim/manguito-cms-core'
import {
  DECIMAL_LIMIT,
  INTEGER_MAX,
  INTEGER_MIN,
  ISO_TIMESTAMP,
  VARCHAR_DEFAULT_LIMIT,
  isRealDate,
  patternOf,
} from '../field-values.js'
import { resolverKey } from '../programmatic/resolve.js'
import { paragraphTypeOf } from '../relation-input.js'
import { VALID_MEDIA_TYPES } from '../media-types.js'

// admin-row is the stored row: the admin list returns it, and so do the admin
// write responses (POST, PATCH and the singleton PUT).
export type ResponseShape = 'public-list' | 'public-item' | 'admin-row' | 'admin-item'

type DocType = ParsedContentType | ParsedTaxonomyType
type Surface = 'public' | 'row' | 'admin-item' | 'body'
type Shape = Record<string, z.ZodType>
// The type that owns a field, so a programmatic field finds its declared `returns`.
type Owner = { typeName: string; returns?: ReadonlyMap<string, z.ZodType> | undefined }

// ─── Names ────────────────────────────────────────────────────────────────────

// `${machineName}.${shape}`, e.g. `content--post.public-item`. Machine names
// already fit OpenAPI's component-key charset, and keeping them whole means
// paragraph--hero and content--hero, or post_2 and post2, never share a name.
function componentName(machineName: string, shape: ResponseShape | 'included' | 'input' | 'create' | 'update'): string {
  return `${machineName}.${shape}`
}

const SURFACE: Record<ResponseShape | 'included', Surface> = {
  'public-list': 'public',
  'public-item': 'public',
  'admin-row': 'row',
  'admin-item': 'admin-item',
  included: 'row',
}

// Whether a client sends and addresses this type by slug: collection content.
// A singleton's table has a slug column too, which its responses carry, but
// the API sets it to the type's name and takes none from a request.
export function hasSlug(type: DocType): boolean {
  return type.schema_type === 'content-type' && !type.only_one
}

// ─── Scalars ──────────────────────────────────────────────────────────────────

const uuid = () => z.uuid()

// Postgres's text form of `timestamp` (without time zone), which is what the
// API serves for every timestamp column: the drivers hand it over unparsed.
const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/
const timestamp = () =>
  z.string().regex(PG_TIMESTAMP).openapi({
    description:
      'Postgres timestamp text without a time zone, as returned with the default ISO DateStyle: YYYY-MM-DD HH:MM:SS[.ffffff]',
    example: '2026-01-02 03:04:05.123456',
  })

// created_at and updated_at: the same text, stamped with timezone('utc', now())
// whatever the database's time zone (#128), so the text is UTC though it
// carries no zone (#126). A date field's value is whatever the client stored,
// so it keeps the plain description.
const systemTimestamp = () =>
  z.string().regex(PG_TIMESTAMP).openapi({
    description:
      'UTC, as Postgres timestamp text without a time zone, as returned with the default ISO DateStyle: YYYY-MM-DD HH:MM:SS[.ffffff]. Read it as UTC; a parser that assumes local time will be off by its offset.',
    example: '2026-01-02 03:04:05.123456',
  })

// A date as a body may send it: the rule the API checks (field-values.ts).
const isoDate = () =>
  z.string().regex(ISO_TIMESTAMP).refine(isRealDate).openapi({
    description:
      'An ISO 8601 date, optionally with a time (after T or a space) and a zone (Z or an offset). It must name a real calendar date and time.',
    example: '2026-10-11T09:30:00Z',
  })

// Postgres's text form of `numeric`, which a float field is stored as. The
// driver returns numeric as a string, so the API serves `"4.5"`, not 4.5.
const PG_NUMERIC = /^-?\d+(\.\d+)?$/
const decimal = () =>
  z.string().regex(PG_NUMERIC).openapi({ description: 'A decimal, served as a string', example: '4.5' })

// A scalar field's value. A response serves what the column returns, which
// differs from what a body sends for floats (decimal text vs a number) and
// dates (Postgres timestamp text vs an ISO string).
function scalarSchema(field: ParsedField, surface: Surface): z.ZodType {
  const { validation } = field
  switch (field.field_type) {
    case 'text/plain': {
      // A body is held to the column, as the API checks: the declared limit,
      // or the default varchar length.
      const limit = validation.limit ?? (surface === 'body' ? VARCHAR_DEFAULT_LIMIT : undefined)
      let s = z.string()
      if (limit !== undefined) s = s.max(limit)
      // A pattern that does not compile is left off, as the API skips it.
      const pattern = validation.pattern === undefined ? null : patternOf(validation.pattern)
      if (pattern) s = s.regex(pattern)
      return s
    }
    case 'text/rich':
      return z.string()
    case 'integer': {
      // A body is held to the integer column too; the tighter bound wins.
      let s = z.number().int()
      if (surface === 'body') s = s.min(INTEGER_MIN).max(INTEGER_MAX)
      if (validation.min !== undefined) s = s.min(validation.min)
      if (validation.max !== undefined) s = s.max(validation.max)
      return s
    }
    case 'float': {
      if (surface !== 'body') return decimal()
      // Less than DECIMAL_LIMIT in size, as the API checks. A declared bound
      // inside that range replaces it on its side: OpenAPI 3.0 cannot state an
      // exclusive and an inclusive bound on one side.
      let s = z.number()
      const { min, max } = validation
      s = min !== undefined && min > -DECIMAL_LIMIT ? s.min(min) : s.gt(-DECIMAL_LIMIT)
      s = max !== undefined && max < DECIMAL_LIMIT ? s.max(max) : s.lt(DECIMAL_LIMIT)
      return s
    }
    case 'boolean':
      return z.boolean()
    case 'date':
      return surface === 'body' ? isoDate() : timestamp()
    case 'enum': {
      const values = validation.allowed_values ?? []
      return values.length === 0 ? z.string() : z.enum(values as [string, ...string[]])
    }
    default:
      return z.unknown()
  }
}

// ─── Relations ────────────────────────────────────────────────────────────────

const isMany = (field: ParsedField) => relationCardinality(field) === 'many'
const idForm = (many: boolean) => (many ? z.array(uuid()) : uuid())
const listOf = (many: boolean, item: z.ZodType) => (many ? z.array(item) : item)

function targetTypeOf(field: ParsedField, registry: SchemaRegistry): DocType | undefined {
  const ui = field.ui_component
  if (ui.component !== 'typeahead-select') return undefined
  return registry.content_types[ui.ref] ?? registry.taxonomy_types[ui.ref]
}

// A paragraph field has no column, so a stored row never carries it.
function paragraphFieldSchema(field: ParsedField, registry: SchemaRegistry, surface: Surface): z.ZodType | undefined {
  if (surface === 'row') return undefined
  const pType = paragraphTypeOf(field, registry)
  if (!pType) return z.unknown()
  const many = isMany(field)
  switch (surface) {
    case 'public':
      return z.union([idForm(many), listOf(many, paragraphSchema(pType, registry, 'included'))])
    case 'admin-item':
    case 'body':
      return listOf(many, paragraphSchema(pType, registry, surface))
  }
}

// A many-to-many field has no column either. A public 'one' reference that
// `include` expands reads null when the target is unpublished.
function referenceFieldSchema(field: ParsedField, registry: SchemaRegistry, surface: Surface): z.ZodType | undefined {
  const many = isMany(field)
  if (surface === 'row' && many) return undefined
  const target = surface === 'public' ? targetTypeOf(field, registry) : undefined
  if (!target) return idForm(many)
  const included = typeSchema(target, registry, 'included')
  return z.union([idForm(many), many ? z.array(included) : included.nullable()])
}

// A field's value schema on a surface, or undefined when the surface leaves
// the field out.
function fieldSchema(
  field: ParsedField,
  registry: SchemaRegistry,
  surface: Surface,
  owner?: Owner
): z.ZodType | undefined {
  switch (field.field_type) {
    case 'programmatic': {
      // Resolved for the requested type only, never for an included row. A
      // declared `returns` types the value; a resolver that fails serves null.
      if (surface !== 'public') return undefined
      const returns = owner && owner.returns?.get(resolverKey(owner.typeName, field.name))
      return returns ? returns.nullable() : z.unknown()
    }
    case 'image':
    case 'video':
    case 'file':
      return surface === 'public' ? publicMediaSchema() : uuid()
    case 'paragraph':
      return paragraphFieldSchema(field, registry, surface)
    case 'reference':
      return referenceFieldSchema(field, registry, surface)
    default:
      return scalarSchema(field, surface)
  }
}

// ─── Object entries ───────────────────────────────────────────────────────────

// Whether the API stores and returns null for a field (#56). A column-backed
// field follows its column, so an optional boolean (NOT NULL, default false)
// does not. A list relation never does: it is [] when empty, and the API
// refuses null for it. A column-less "one" paragraph is null when empty.
function acceptsNull(field: ParsedField): boolean {
  if (relationCardinality(field) === 'many') return false
  return field.db_column ? field.db_column.nullable : field.nullable
}

// Live fields only: a removed field is neither served nor accepted. A field
// that is not required may be left out; a programmatic field always may be
// (a list can leave it out with on_list: false).
function fieldEntries(
  fields: readonly ParsedField[],
  registry: SchemaRegistry,
  surface: Surface,
  owner?: Owner
): Shape {
  const entries: Shape = {}
  for (const field of fields) {
    if (field.removed === true) continue
    const schema = fieldSchema(field, registry, surface, owner)
    if (schema === undefined) continue
    if (field.field_type === 'programmatic') {
      entries[field.name] = schema.optional()
      continue
    }
    const nullable = acceptsNull(field) ? schema.nullable() : schema
    entries[field.name] = field.required ? nullable : nullable.optional()
  }
  return entries
}

const SYSTEM_COLUMN: Record<SystemField['db_type'], () => z.ZodType> = {
  uuid,
  timestamp: systemTimestamp,
  varchar: () => z.string(),
  boolean: () => z.boolean(),
  integer: () => z.number().int(),
}

// Every response row is read with SELECT * (or RETURNING *), so it carries
// all of its table's system columns: base_path_id and slug on every content
// row, singletons included; parent_id, order and the rest on a paragraph row.
function systemEntries(type: DocType | ParsedParagraphType): Shape {
  const entries: Shape = {}
  for (const s of type.system_fields) {
    const schema = SYSTEM_COLUMN[s.db_type]()
    entries[s.name] = s.nullable ? schema.nullable() : schema
  }
  return entries
}

// ─── Named object schemas ─────────────────────────────────────────────────────

function typeSchema(
  type: DocType,
  registry: SchemaRegistry,
  shape: ResponseShape | 'included',
  returns?: ReadonlyMap<string, z.ZodType>
) {
  return z
    .strictObject({
      ...systemEntries(type),
      ...fieldEntries(type.fields, registry, SURFACE[shape], { typeName: type.name, returns }),
    })
    .openapi(componentName(type.name, shape))
}

function paragraphSchema(pType: ParsedParagraphType, registry: SchemaRegistry, shape: 'included' | 'admin-item' | 'body') {
  if (shape === 'body') {
    return z.object(fieldEntries(pType.fields, registry, 'body')).openapi(componentName(pType.name, 'input'))
  }
  return z
    .strictObject({ ...systemEntries(pType), ...fieldEntries(pType.fields, registry, SURFACE[shape]) })
    .openapi(componentName(pType.name, shape))
}

// ─── Public API ───────────────────────────────────────────────────────────────

export function typeResponseSchema(
  type: DocType,
  registry: SchemaRegistry,
  shape: ResponseShape,
  programmaticReturns?: ReadonlyMap<string, z.ZodType>
) {
  return typeSchema(type, registry, shape, programmaticReturns)
}

// A request body: the writable fields (no system or programmatic field), plus
// `published` and, for collection content, `slug`. An update may send any
// subset. Bodies are not strict, matching the handlers, which ignore extra keys.
export function writeBodySchema(type: DocType, registry: SchemaRegistry, op: 'create' | 'update') {
  const body = z.object({
    ...fieldEntries(type.fields, registry, 'body'),
    published: z.boolean().optional(),
    ...(hasSlug(type) && { slug: z.string() }),
  })
  return op === 'create'
    ? body.openapi(componentName(type.name, 'create'))
    : body.partial().openapi(componentName(type.name, 'update'))
}

const mediaEntries = () => ({
  id: uuid(),
  type: z.enum([...VALID_MEDIA_TYPES]),
  url: z.string(),
  mime_type: z.string(),
  alt: z.string().nullable(),
  file_size: z.number().int(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  duration: z.number().int().nullable(),
  created_at: systemTimestamp(),
  updated_at: systemTimestamp(),
})

// A row of the media table, as the admin media routes return it: with the
// derived reference_count (ADR api/0014).
export function mediaItemSchema() {
  return z.strictObject({ ...mediaEntries(), reference_count: z.number().int() }).openapi('MediaItem')
}

// A media field resolved in a public read: the media row without the reference
// count, which public responses never carry (ADR api/0017).
export function publicMediaSchema() {
  return z.strictObject(mediaEntries()).openapi('PublicMedia')
}

// A user as the admin user routes SELECT it (routes/admin/users.ts): never the
// password hash or token version.
const userEntries = () => ({
  id: uuid(),
  email: z.string(),
  role: z.string(),
  must_change_password: z.boolean(),
  created_at: systemTimestamp(),
  updated_at: systemTimestamp(),
})

export function userSchema() {
  return z.strictObject(userEntries()).openapi('User')
}

// The create response: the user, plus the one-time password it must change.
export function createdUserSchema() {
  return z.strictObject({ ...userEntries(), temporary_password: z.string() }).openapi('CreatedUser')
}

// ─── Envelopes ────────────────────────────────────────────────────────────────

export function itemEnvelope(data: z.ZodType) {
  return z.strictObject({ ok: z.literal(true), data })
}

export function listEnvelope(data: z.ZodType) {
  return z.strictObject({
    ok: z.literal(true),
    data: z.array(data),
    meta: z.strictObject({
      total: z.number().int(),
      page: z.number().int(),
      per_page: z.number().int(),
      total_pages: z.number().int(),
      has_next: z.boolean(),
      has_prev: z.boolean(),
    }),
  })
}

export function errorEnvelope(codes: readonly [string, ...string[]]) {
  return z.strictObject({
    ok: z.literal(false),
    error: z.strictObject({
      code: z.enum(codes),
      message: z.string(),
      details: z.unknown().optional(),
    }),
  })
}

export function okEnvelope() {
  return z.strictObject({ ok: z.literal(true) })
}
