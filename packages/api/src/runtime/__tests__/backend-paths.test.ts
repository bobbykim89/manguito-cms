import { describe, it, expect } from 'vitest'
import { isBackendPath, isAdminPanelPath } from '../backend-paths.js'

// The dev server and the server `manguito build` generates both front two
// things: the Hono app and the admin SPA. A backend path this predicate misses
// does not 404 — it reaches the SPA, which renders its shell (dev) or a 404
// (built server). These cases pin which paths reach Hono.

describe('isBackendPath', () => {
  it('routes the public API prefix to Hono', () => {
    expect(isBackendPath('/api', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
    expect(isBackendPath('/api/posts', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
    expect(isBackendPath('/api/posts?page=2', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
  })

  it('routes the admin API to Hono', () => {
    expect(isBackendPath('/admin/api', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
    expect(isBackendPath('/admin/api/config', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
  })

  it('honours a custom api prefix', () => {
    expect(isBackendPath('/content/posts', { apiPrefix: '/content', adminPrefix: '/admin' })).toBe(true)
    expect(isBackendPath('/api/posts', { apiPrefix: '/content', adminPrefix: '/admin' })).toBe(false)
  })

  it('matches the api prefix only as whole path segments', () => {
    // MUTATION: bare `path.startsWith(apiPrefix)`. A prefix of /a then claims
    // every admin page, and /api claims /apiary.
    expect(isBackendPath('/admin/content', { apiPrefix: '/a', adminPrefix: '/admin' })).toBe(false)
    expect(isBackendPath('/apiary', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(false)
    expect(isBackendPath('/a/posts', { apiPrefix: '/a', adminPrefix: '/admin' })).toBe(true)
  })

  it('matches the admin API only as whole path segments', () => {
    // MUTATION: bare `path.startsWith('/admin/api')`. An admin page named
    // /admin/apikeys would then be sent to the API.
    expect(isBackendPath('/admin/apikeys', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(false)
  })

  // /graphql is mounted at an absolute path, a sibling of the api prefix
  // rather than nested under it.
  it('routes the GraphQL endpoint to Hono, with or without a query string', () => {
    expect(isBackendPath('/graphql', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
    expect(isBackendPath('/graphql?query=%7B__typename%7D', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
  })

  it('routes the versioned GraphQL endpoints to Hono', () => {
    // MUTATION: match only an exact /graphql. /graphql/v1 then reaches the SPA.
    expect(isBackendPath('/graphql/v1', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
    expect(isBackendPath('/graphql/v12?query=%7B__typename%7D', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
  })

  it('routes /graphql to Hono even under a non-default api prefix', () => {
    expect(isBackendPath('/graphql', { apiPrefix: '/content', adminPrefix: '/admin' })).toBe(true)
  })

  it('leaves admin SPA and static routes alone', () => {
    for (const path of ['/', '/admin', '/admin/content/post', '/assets/index.js', '/favicon.ico']) {
      expect(isBackendPath(path, { apiPrefix: '/api', adminPrefix: '/admin' }), path).toBe(false)
    }
  })

  it('does not match paths that merely start with the graphql segment', () => {
    expect(isBackendPath('/graphqlfoo', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(false)
    expect(isBackendPath('/admin/graphql', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(false)
  })

  it('routes the admin API under a custom admin prefix', () => {
    const prefixes = { apiPrefix: '/api', adminPrefix: '/dashboard' }
    expect(isBackendPath('/dashboard/api/x', prefixes)).toBe(true)
    expect(isBackendPath('/dashboard/content', prefixes)).toBe(false)
    // MUTATION: keep the fixed /admin/api root.
    expect(isBackendPath('/admin/api/config', prefixes)).toBe(false)
    expect(isBackendPath('/admin/api/config', { apiPrefix: '/api', adminPrefix: '/admin' })).toBe(true)
    // MUTATION: drop the segment boundary on the admin root.
    expect(isBackendPath('/dashboard/apikeys', prefixes)).toBe(false)
  })
})

// The Node server `manguito build` generates serves the admin panel for the
// paths this predicate accepts (#181).
describe('isAdminPanelPath', () => {
  it('accepts the admin prefix itself and paths under it, with or without a query string', () => {
    for (const path of ['/admin', '/admin/', '/admin/content/post', '/admin/assets/index.js', '/admin?x=1']) {
      expect(isAdminPanelPath(path, '/admin'), path).toBe(true)
    }
  })

  it('matches the admin prefix only as whole path segments', () => {
    // MUTATION: bare `path.startsWith(adminPrefix)`, as the generated Node
    // server had it. /administrator then gets the panel's index.html.
    for (const path of ['/administrator', '/admin-foo', '/adminx/assets/a.js']) {
      expect(isAdminPanelPath(path, '/admin'), path).toBe(false)
    }
  })

  it('honours a custom admin prefix', () => {
    expect(isAdminPanelPath('/dashboard/media', '/dashboard')).toBe(true)
    expect(isAdminPanelPath('/admin/media', '/dashboard')).toBe(false)
  })
})
