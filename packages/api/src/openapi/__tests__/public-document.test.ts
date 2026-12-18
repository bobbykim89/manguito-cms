import { describe, it, expect } from 'vitest'
import { normalizePrefix } from '../../paths'
import { PAGINATION } from '../../routes/query-params'
import { toOpenApiPath, type DocumentInput } from '../document-parts'
import { buildPublicDocument } from '../public-document'
import { makeOpenApiFixture } from './openapi.fixture'

const fx = makeOpenApiFixture('oapd')
const input: DocumentInput = { registry: fx.registry, prefix: '/api', name: 'Test CMS', rateLimited: false }
const doc = buildPublicDocument(input)

type Operation = {
  parameters?: Array<{ name: string; in: string; schema?: Record<string, unknown> }>
  responses: Record<string, { content?: Record<string, { schema: Record<string, unknown> }> }>
}
type PathItem = Record<string, Operation>

const pathItem = (d: typeof doc, path: string) => (d.paths as Record<string, PathItem>)[path]!
const getOf = (d: typeof doc, path: string) => pathItem(d, path)['get']!

const contentList = `/api/${fx.basePath}`
const taxonomyList = `/api/taxonomy/${fx.names.tag}`

// The `code` enum of an error response, read through the error envelope.
function errorCodes(op: Operation, status: string): unknown {
  const schema = op.responses[status]?.content?.['application/json']?.schema as
    | { properties: { error: { properties: { code: { enum: string[] } } } } }
    | undefined
  return schema?.properties.error.properties.code.enum
}

describe('toOpenApiPath', () => {
  it("rewrites every ':param' segment into '{param}'", () => {
    // MUTATION: replace only the first ':param'. The second segment stays in Hono form.
    expect(toOpenApiPath('/api/a/:slug/b/:id')).toBe('/api/a/{slug}/b/{id}')
    expect(toOpenApiPath('/api/content')).toBe('/api/content')
  })
})

describe('buildPublicDocument', () => {
  it('declares OpenAPI 3.0.3 and titles the document from the name', () => {
    // MUTATION: hardcode 'Manguito CMS Public API' as the title.
    expect(doc.openapi).toBe('3.0.3')
    expect(doc.info).toEqual({ title: 'Test CMS Public API', version: '1.0.0' })
  })

  it('lists every public route under the prefix, in {param} form', () => {
    // MUTATION: leave the media entries in buildPublicDocument.
    // MUTATION: build the post's collection path from its type name, as
    // core's removed `api.collection_path` did, instead of the app's path
    // builders. The post's paths then differ from what the
    // app registers.
    expect(Object.keys(doc.paths).sort()).toEqual(
      [
        '/api/content',
        '/api/taxonomy',
        contentList,
        `${contentList}/{slug}`,
        `/api/${fx.singletonBasePath}`,
        taxonomyList,
        `${taxonomyList}/{id}`,
      ].sort()
    )
  })

  it('gives each route only the query parameters its handler reads', () => {
    // MUTATION: document the taxonomy list with pagination only, as before
    // #164.
    const names = (path: string) => (getOf(doc, path).parameters ?? []).map((p) => p.name).sort()
    expect(names(taxonomyList)).toEqual(['filter', 'include', 'page', 'per_page', 'sort_by', 'sort_order'])
    expect(names(contentList)).toEqual(['filter', 'include', 'page', 'per_page', 'sort_by', 'sort_order'])
    expect(names(`${contentList}/{slug}`)).toEqual(['include', 'slug'])
    expect(names(`/api/${fx.singletonBasePath}`)).toEqual([])
    expect(names(`${taxonomyList}/{id}`)).toEqual(['id', 'include'])
  })

  it("orders the content list's parameters as the handler documents them", () => {
    // MUTATION: spread the shared list parameters before include. include
    // then follows filter instead of per_page.
    const order = (getOf(doc, contentList).parameters ?? []).map((p) => p.name)
    expect(order).toEqual(['page', 'per_page', 'include', 'sort_by', 'sort_order', 'filter'])
  })

  it("orders the taxonomy list's parameters as the content list's", () => {
    // MUTATION: the taxonomy list spreads the shared list parameters before
    // include, so include follows filter.
    const order = (getOf(doc, taxonomyList).parameters ?? []).map((p) => p.name)
    expect(order).toEqual(['page', 'per_page', 'include', 'sort_by', 'sort_order', 'filter'])
  })

  it('types item ids as UUIDs and slugs as strings', () => {
    // MUTATION: document `id` as a plain string. Ids are uuid columns.
    const param = (path: string, name: string) => getOf(doc, path).parameters!.find((p) => p.name === name)!.schema
    expect(param(`${taxonomyList}/{id}`, 'id')).toMatchObject({ type: 'string', format: 'uuid' })
    expect(param(`${contentList}/{slug}`, 'slug')).toEqual({ type: 'string' })
  })

  it("spells out the filter value formats the list routes accept", () => {
    // MUTATION: describe dates only as "ISO 8601". The validator refuses
    // valid ISO 8601 forms (a +0530 offset, 9 fraction digits), so a reader
    // couldn't tell which ones it takes.
    for (const path of [contentList, taxonomyList]) {
      const filter = getOf(doc, path).parameters!.find((p) => p.name === 'filter')
      expect(JSON.stringify(filter), path).toContain('YYYY-MM-DD[(T| )HH:MM[:SS[.ffffff]]][Z|±HH:MM]')
    }
  })

  it('documents only GET operations', () => {
    // MUTATION: copy an admin write route (a POST on the post's collection)
    // into the public document.
    for (const [path, item] of Object.entries(doc.paths as Record<string, PathItem>)) {
      expect(Object.keys(item), path).toEqual(['get'])
    }
  })

  // Every error response each route documents, exactly: the codes its handler
  // returns, by status, plus the limiter's 429 on the routes that carry it.
  const singleton = `/api/${fx.singletonBasePath}`
  const LIMITED = ['/api/content', '/api/taxonomy', contentList, taxonomyList]
  const ERRORS: Record<string, Record<string, string[]>> = {
    '/api/content': {},
    '/api/taxonomy': {},
    [contentList]: { 400: ['INVALID_PAGINATION', 'INVALID_SORT_FIELD', 'INVALID_FILTER_FIELD', 'INVALID_FILTER_VALUE', 'INVALID_INCLUDE_FIELD'] },
    [`${contentList}/{slug}`]: { 400: ['INVALID_INCLUDE_FIELD'], 404: ['SLUG_NOT_FOUND'] },
    [singleton]: { 404: ['NOT_FOUND'] },
    [taxonomyList]: { 400: ['INVALID_PAGINATION', 'INVALID_SORT_FIELD', 'INVALID_FILTER_FIELD', 'INVALID_FILTER_VALUE', 'INVALID_INCLUDE_FIELD'] },
    [`${taxonomyList}/{id}`]: { 400: ['INVALID_INCLUDE_FIELD'], 404: ['NOT_FOUND'] },
  }
  const DESCRIPTIONS: Record<string, string> = {
    400: 'Invalid query parameters',
    404: 'Not found',
    429: 'Too many requests',
  }

  // A route's error responses as { status: codes }.
  function errorMap(op: Operation): Record<string, unknown> {
    return Object.fromEntries(
      Object.keys(op.responses)
        .filter((status) => status !== '200')
        .map((status) => [status, errorCodes(op, status)])
    )
  }

  it.each([false, true])("lists each route's error codes exactly (rateLimited: %s)", (rateLimited) => {
    // MUTATION: drop the content list's INVALID_FILTER_VALUE; or swap the content item's
    // SLUG_NOT_FOUND for NOT_FOUND; or always add the 429 (the false case
    // then has one); or rate limit the singleton (the true case then has one).
    const built = buildPublicDocument({ ...input, rateLimited })
    expect(Object.keys(ERRORS).sort()).toEqual(Object.keys(built.paths).sort())
    for (const [path, errors] of Object.entries(ERRORS)) {
      const expected = rateLimited && LIMITED.includes(path) ? { ...errors, 429: ['RATE_LIMITED'] } : errors
      expect(errorMap(getOf(built, path)), path).toEqual(expected)
    }
  })

  it('describes each error status by what it means', () => {
    // MUTATION: label every non-404 error 'Invalid request'. The 429
    // description then fails.
    const limited = buildPublicDocument({ ...input, rateLimited: true })
    for (const path of Object.keys(ERRORS)) {
      const responses = getOf(limited, path).responses as Record<string, { description: string }>
      for (const [status, response] of Object.entries(responses)) {
        if (status !== '200') expect(response.description, `${path} ${status}`).toBe(DESCRIPTIONS[status])
      }
    }
  })

  it('bounds per_page by the shared pagination limits', () => {
    // MUTATION: write the maximum as a literal 50 instead of PAGINATION.MAX_PER_PAGE.
    for (const path of [contentList, taxonomyList]) {
      const perPage = getOf(doc, path).parameters!.find((p) => p.name === 'per_page')!
      expect(perPage.schema, path).toMatchObject({ minimum: 1, maximum: PAGINATION.MAX_PER_PAGE, default: PAGINATION.DEFAULT_PER_PAGE })
    }
  })

  it('describes embedded media without a reference count', () => {
    // MUTATION: keep mediaItemSchema() for the public surface's media fields.
    const schemas = (doc.components?.schemas ?? {}) as Record<string, { properties?: Record<string, unknown> }>
    expect(schemas['MediaItem']).toBeUndefined()
    expect(schemas['PublicMedia']!.properties).not.toHaveProperty('reference_count')
    expect(schemas['PublicMedia']!.properties).toHaveProperty('url')
  })

  it('says what a timestamp value looks like', () => {
    // MUTATION: drop the timestamp schema's description. A reader then sees
    // only a regex for values that are not ISO 8601.
    const media = doc.components?.schemas?.['PublicMedia'] as { properties: Record<string, { description?: string }> }
    expect(media.properties['created_at']!.description).toMatch(/without a time zone.*default ISO DateStyle/)
  })

  // #126: created_at/updated_at come from the database's now() on a UTC session,
  // but the text carries no zone, so a client has to be told. A date field's
  // value is whatever the client stored, so it makes no such promise.
  // MUTATION: give system timestamps the date fields' schema → nothing says
  // they are UTC, and the admin read them as browser-local time.
  it('says system timestamps are UTC, and claims no zone for date fields', () => {
    const schemas = (doc.components?.schemas ?? {}) as Record<string, { properties?: Record<string, { description?: string }> }>
    const media = schemas['PublicMedia']!.properties!
    expect(media['created_at']!.description).toMatch(/\bUTC\b/)
    expect(media['updated_at']!.description).toMatch(/\bUTC\b/)

    const withDateField = Object.values(schemas).find((c) => c.properties?.['published_on'])
    expect(withDateField, 'a fixture schema with the published_on date field').toBeDefined()
    expect(withDateField!.properties!['created_at']!.description).toMatch(/\bUTC\b/)
    expect(withDateField!.properties!['published_on']!.description).not.toMatch(/\bUTC\b/)
  })

  it('builds every path from the normalized prefix (Review Focus 5)', () => {
    // MUTATION: append '/' to the prefix before joining. Every path then holds '//'.
    const cms = buildPublicDocument({ ...input, prefix: normalizePrefix('/cms/') })
    const paths = Object.keys(cms.paths)
    expect(paths.length).toBe(Object.keys(doc.paths).length)
    for (const path of paths) {
      expect(path.startsWith('/cms/'), path).toBe(true)
      expect(path.includes('//'), path).toBe(false)
    }
  })
})
