import { describe, it, expect } from 'vitest'
import { normalizePrefix } from '../../paths'
import { PAGINATION } from '../../routes/query-params'
import { buildPublicDocument, toOpenApiPath, type DocumentInput } from '../public-document'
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
const mediaList = '/api/media'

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
    expect(toOpenApiPath('/api/media')).toBe('/api/media')
  })
})

describe('buildPublicDocument', () => {
  it('declares OpenAPI 3.0.3 and titles the document from the name', () => {
    // MUTATION: hardcode 'Manguito CMS Public API' as the title.
    expect(doc.openapi).toBe('3.0.3')
    expect(doc.info).toEqual({ title: 'Test CMS Public API', version: '1.0.0' })
  })

  it('lists every public route under the prefix, in {param} form', () => {
    // MUTATION: take the collection paths from core's `api.collection_path`
    // (the old bug) instead of the app's path builders. The post's paths
    // then differ from what the app registers.
    expect(Object.keys(doc.paths).sort()).toEqual(
      [
        '/api/content',
        '/api/taxonomy',
        contentList,
        `${contentList}/{slug}`,
        `/api/${fx.singletonBasePath}`,
        taxonomyList,
        `${taxonomyList}/{id}`,
        mediaList,
        '/api/media/{id}',
      ].sort()
    )
  })

  it('gives each route only the query parameters its handler reads', () => {
    // MUTATION: give every list the content list's parameters. The taxonomy
    // list then names include, sort_by, sort_order and filter too.
    const names = (path: string) => (getOf(doc, path).parameters ?? []).map((p) => p.name).sort()
    expect(names(taxonomyList)).toEqual(['page', 'per_page'])
    expect(names(contentList)).toEqual(['filter', 'include', 'page', 'per_page', 'sort_by', 'sort_order'])
    expect(names(`${contentList}/{slug}`)).toEqual(['include', 'slug'])
    expect(names(`/api/${fx.singletonBasePath}`)).toEqual([])
    expect(names(`${taxonomyList}/{id}`)).toEqual(['id'])
    expect(names(mediaList)).toEqual(['page', 'per_page', 'type'])
  })

  it('documents only GET operations', () => {
    // MUTATION: copy an admin write route (a POST on the post's collection)
    // into the public document.
    for (const [path, item] of Object.entries(doc.paths as Record<string, PathItem>)) {
      expect(Object.keys(item), path).toEqual(['get'])
    }
  })

  it("lists a content list's 400 codes, and a 429 only when rate limiting is on", () => {
    // MUTATION: always add the 429. The rateLimited: false document then has one.
    const list = getOf(doc, contentList)
    expect(errorCodes(list, '400')).toEqual(
      expect.arrayContaining(['INVALID_PAGINATION', 'INVALID_SORT_FIELD', 'INVALID_FILTER_FIELD', 'INVALID_INCLUDE_FIELD'])
    )
    expect(list.responses['429']).toBeUndefined()

    const limited = buildPublicDocument({ ...input, rateLimited: true })
    expect(errorCodes(getOf(limited, contentList), '429')).toEqual(['RATE_LIMITED'])
    expect(errorCodes(getOf(limited, mediaList), '429')).toEqual(['RATE_LIMITED'])
    // The singleton and item routes are never rate limited.
    expect(getOf(limited, `/api/${fx.singletonBasePath}`).responses['429']).toBeUndefined()
    expect(getOf(limited, `${contentList}/{slug}`).responses['429']).toBeUndefined()
  })

  it('bounds per_page by the shared pagination limits', () => {
    // MUTATION: write the maximum as a literal 50 instead of PAGINATION.MAX_PER_PAGE.
    for (const path of [contentList, taxonomyList, mediaList]) {
      const perPage = getOf(doc, path).parameters!.find((p) => p.name === 'per_page')!
      expect(perPage.schema, path).toMatchObject({ minimum: 1, maximum: PAGINATION.MAX_PER_PAGE, default: PAGINATION.DEFAULT_PER_PAGE })
    }
  })

  it('says what a timestamp value looks like', () => {
    // MUTATION: drop the timestamp schema's description. A reader then sees
    // only a regex for values that are not ISO 8601.
    const media = doc.components?.schemas?.['MediaItem'] as { properties: Record<string, { description?: string }> }
    expect(media.properties['created_at']!.description).toMatch(/without a time zone.*default ISO DateStyle/)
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
