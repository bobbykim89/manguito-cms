// Zod schemas for the OpenAPI documents: one per type and response shape, the
// request bodies, and the response envelopes (spec docs/v2/openapi-docs.md §6).
//
// The scalar, nullability and cardinality rules are the ones the routes codegen
// used (fieldToZodSchema, fieldEntrySchema, acceptsNull), returning Zod values
// instead of source text. Relation fields depend on the shape a route returns:
//
//   shape        media         paragraph              reference
//   public       media object  id(s) | included rows  id(s) | included rows
//   included     id            id(s)                  id(s)
//   admin-item   id            admin rows             id(s)
//   admin-list   id            absent                 id ('one'), absent ('many')
//   body         id            input objects          id(s)
//
// "included" is a row a public route expands through `include`: the repository
// returns it as stored, so its own relations stay ids. That is also what stops
// a self-referencing type from expanding forever.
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
import { VALID_MEDIA_TYPES } from '../routes/media.js'

export type ResponseShape = 'public-list' | 'public-item' | 'admin-list' | 'admin-item'

type DocType = ParsedContentType | ParsedTaxonomyType
type Surface = 'public' | 'included' | 'admin-item' | 'admin-list' | 'body'
type Shape = Record<string, z.ZodType>

// ─── Names ────────────────────────────────────────────────────────────────────

// The full machine name, so a paragraph and a content type that share a
// segment (paragraph--hero, content--hero) never share a component name.
function componentName(machineName: string, suffix: string): string {
  const pascal = machineName
    .split(/[_-]/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('')
  return pascal + suffix
}

const SHAPE_SUFFIX: Record<ResponseShape | 'included', string> = {
  'public-list': 'PublicList',
  'public-item': 'PublicItem',
  'admin-list': 'AdminList',
  'admin-item': 'AdminItem',
  included: 'Included',
}

// ─── Scalars ──────────────────────────────────────────────────────────────────

const uuid = () => z.uuid()
const datetime = () => z.iso.datetime()

function scalarSchema(field: ParsedField): z.ZodType {
  const { validation } = field
  switch (field.field_type) {
    case 'text/plain': {
      let s = z.string()
      if (validation.limit !== undefined) s = s.max(validation.limit)
      if (validation.pattern !== undefined) s = s.regex(new RegExp(validation.pattern))
      return s
    }
    case 'text/rich':
      return z.string()
    case 'integer':
    case 'float': {
      let s = field.field_type === 'integer' ? z.number().int() : z.number()
      if (validation.min !== undefined) s = s.min(validation.min)
      if (validation.max !== undefined) s = s.max(validation.max)
      return s
    }
    case 'boolean':
      return z.boolean()
    case 'date':
      return datetime()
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

function paragraphTypeOf(field: ParsedField, registry: SchemaRegistry): ParsedParagraphType | undefined {
  const ui = field.ui_component
  return ui.component === 'paragraph-embed' ? registry.paragraph_types[ui.ref] : undefined
}

function targetTypeOf(field: ParsedField, registry: SchemaRegistry): DocType | undefined {
  const ui = field.ui_component
  if (ui.component !== 'typeahead-select') return undefined
  return registry.content_types[ui.ref] ?? registry.taxonomy_types[ui.ref]
}

function paragraphFieldSchema(field: ParsedField, registry: SchemaRegistry, surface: Surface): z.ZodType | undefined {
  if (surface === 'admin-list') return undefined
  const pType = paragraphTypeOf(field, registry)
  if (!pType) return z.unknown()
  const many = isMany(field)
  switch (surface) {
    case 'public':
      return z.union([idForm(many), listOf(many, paragraphSchema(pType, registry, 'included'))])
    case 'included':
      return idForm(many)
    case 'admin-item':
    case 'body':
      return listOf(many, paragraphSchema(pType, registry, surface))
  }
}

function referenceFieldSchema(field: ParsedField, registry: SchemaRegistry, surface: Surface): z.ZodType | undefined {
  const many = isMany(field)
  if (surface === 'admin-list' && many) return undefined
  const target = surface === 'public' ? targetTypeOf(field, registry) : undefined
  if (!target) return idForm(many)
  return z.union([idForm(many), listOf(many, typeSchema(target, registry, 'included'))])
}

// A field's value schema on a surface, or undefined when the surface leaves
// the field out.
function fieldSchema(field: ParsedField, registry: SchemaRegistry, surface: Surface): z.ZodType | undefined {
  switch (field.field_type) {
    case 'programmatic':
      return surface === 'public' || surface === 'included' ? z.unknown() : undefined
    case 'image':
    case 'video':
    case 'file':
      return surface === 'public' ? mediaItemSchema() : uuid()
    case 'paragraph':
      return paragraphFieldSchema(field, registry, surface)
    case 'reference':
      return referenceFieldSchema(field, registry, surface)
    default:
      return scalarSchema(field)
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
function fieldEntries(fields: readonly ParsedField[], registry: SchemaRegistry, surface: Surface): Shape {
  const entries: Shape = {}
  for (const field of fields) {
    if (field.removed === true) continue
    const schema = fieldSchema(field, registry, surface)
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

function systemEntries(type: DocType): Shape {
  return {
    id: uuid(),
    ...(type.schema_type === 'content-type' && !type.only_one && { slug: z.string() }),
    published: z.boolean(),
    created_at: datetime(),
    updated_at: datetime(),
  }
}

const SYSTEM_COLUMN: Record<SystemField['db_type'], () => z.ZodType> = {
  uuid,
  timestamp: datetime,
  varchar: () => z.string(),
  boolean: () => z.boolean(),
  integer: () => z.number().int(),
}

// A paragraph row is served as stored, so it carries the paragraph table's
// own columns (parent_id, order, ...).
function paragraphSystemEntries(pType: ParsedParagraphType): Shape {
  const entries: Shape = {}
  for (const s of pType.system_fields) {
    const schema = SYSTEM_COLUMN[s.db_type]()
    entries[s.name] = s.nullable ? schema.nullable() : schema
  }
  return entries
}

// ─── Named object schemas ─────────────────────────────────────────────────────

function typeSchema(type: DocType, registry: SchemaRegistry, shape: ResponseShape | 'included') {
  const surface: Surface = shape === 'public-list' || shape === 'public-item' ? 'public' : shape
  return z
    .strictObject({ ...systemEntries(type), ...fieldEntries(type.fields, registry, surface) })
    .openapi(componentName(type.name, SHAPE_SUFFIX[shape]))
}

function paragraphSchema(pType: ParsedParagraphType, registry: SchemaRegistry, surface: 'included' | 'admin-item' | 'body') {
  if (surface === 'body') {
    return z.object(fieldEntries(pType.fields, registry, 'body')).openapi(componentName(pType.name, 'Input'))
  }
  return z
    .strictObject({ ...paragraphSystemEntries(pType), ...fieldEntries(pType.fields, registry, surface) })
    .openapi(componentName(pType.name, SHAPE_SUFFIX[surface]))
}

// ─── Public API ───────────────────────────────────────────────────────────────

export function typeResponseSchema(type: DocType, registry: SchemaRegistry, shape: ResponseShape) {
  return typeSchema(type, registry, shape)
}

// A request body: the writable fields (no system or programmatic field), plus
// `published` and, for collection content, `slug`. An update may send any
// subset. Bodies are not strict, matching the handlers, which ignore extra keys.
export function writeBodySchema(type: DocType, registry: SchemaRegistry, op: 'create' | 'update') {
  const body = z.object({
    ...fieldEntries(type.fields, registry, 'body'),
    published: z.boolean().optional(),
    ...(type.schema_type === 'content-type' && !type.only_one && { slug: z.string() }),
  })
  return op === 'create'
    ? body.openapi(componentName(type.name, 'Create'))
    : body.partial().openapi(componentName(type.name, 'Update'))
}

// A row of the media table, as the media routes and resolved media fields
// return it.
export function mediaItemSchema() {
  return z
    .strictObject({
      id: uuid(),
      type: z.enum([...VALID_MEDIA_TYPES]),
      url: z.string(),
      mime_type: z.string(),
      alt: z.string().nullable(),
      file_size: z.number().int(),
      width: z.number().int().nullable(),
      height: z.number().int().nullable(),
      duration: z.number().int().nullable(),
      reference_count: z.number().int(),
      created_at: datetime(),
      updated_at: datetime(),
    })
    .openapi('MediaItem')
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
