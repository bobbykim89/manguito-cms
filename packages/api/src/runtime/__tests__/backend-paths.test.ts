import { describe, it, expect } from 'vitest'
import { isBackendPath } from '../backend-paths.js'

// The dev server and the server `manguito build` generates both front two
// things: the Hono app and the admin SPA. A backend path this predicate misses
// does not 404 — it reaches the SPA, which renders its shell (dev) or a 404
// (built server). These cases pin which paths reach Hono.

describe('isBackendPath', () => {
  it('routes the public API prefix to Hono', () => {
    expect(isBackendPath('/api', '/api')).toBe(true)
    expect(isBackendPath('/api/posts', '/api')).toBe(true)
    expect(isBackendPath('/api/posts?page=2', '/api')).toBe(true)
  })

  it('routes the admin API to Hono', () => {
    expect(isBackendPath('/admin/api', '/api')).toBe(true)
    expect(isBackendPath('/admin/api/config', '/api')).toBe(true)
  })

  it('honours a custom api prefix', () => {
    expect(isBackendPath('/content/posts', '/content')).toBe(true)
    expect(isBackendPath('/api/posts', '/content')).toBe(false)
  })

  it('matches the api prefix only as whole path segments', () => {
    // MUTATION: bare `path.startsWith(apiPrefix)`. A prefix of /a then claims
    // every admin page, and /api claims /apiary.
    expect(isBackendPath('/admin/content', '/a')).toBe(false)
    expect(isBackendPath('/apiary', '/api')).toBe(false)
    expect(isBackendPath('/a/posts', '/a')).toBe(true)
  })

  it('matches the admin API only as whole path segments', () => {
    // MUTATION: bare `path.startsWith('/admin/api')`. An admin page named
    // /admin/apikeys would then be sent to the API.
    expect(isBackendPath('/admin/apikeys', '/api')).toBe(false)
  })

  // /graphql is mounted at an absolute path, a sibling of the api prefix
  // rather than nested under it.
  it('routes the GraphQL endpoint to Hono, with or without a query string', () => {
    expect(isBackendPath('/graphql', '/api')).toBe(true)
    expect(isBackendPath('/graphql?query=%7B__typename%7D', '/api')).toBe(true)
  })

  it('routes the versioned GraphQL endpoints to Hono', () => {
    // MUTATION: match only an exact /graphql. /graphql/v1 then reaches the SPA.
    expect(isBackendPath('/graphql/v1', '/api')).toBe(true)
    expect(isBackendPath('/graphql/v12?query=%7B__typename%7D', '/api')).toBe(true)
  })

  it('routes /graphql to Hono even under a non-default api prefix', () => {
    expect(isBackendPath('/graphql', '/content')).toBe(true)
  })

  it('leaves admin SPA and static routes alone', () => {
    for (const path of ['/', '/admin', '/admin/content/post', '/assets/index.js', '/favicon.ico']) {
      expect(isBackendPath(path, '/api'), path).toBe(false)
    }
  })

  it('does not match paths that merely start with the graphql segment', () => {
    expect(isBackendPath('/graphqlfoo', '/api')).toBe(false)
    expect(isBackendPath('/admin/graphql', '/api')).toBe(false)
  })
})
