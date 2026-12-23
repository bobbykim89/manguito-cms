import { describe, it, expect } from 'vitest'
import { appSetup, serverEntry, adminStaticRoute } from '../src/codegen/server-entries.js'

describe('appSetup codegen', () => {
  it('threads config.api.rateLimit into the generated createCmsApp call', () => {
    expect(appSetup()).toContain(
      '...(config.api.rateLimit ? { rateLimit: config.api.rateLimit } : {})',
    )
  })

  it('threads config.programmatic.cache into the generated createCmsApp call', () => {
    // MUTATION: leave it out of appSetup(); built servers then always use the default.
    expect(appSetup()).toContain('programmatic: { cache: config.programmatic.cache },')
  })

  it('threads config.server.cors into the generated createCmsApp call', () => {
    expect(appSetup()).toContain(
      '...(config.server.cors ? { cors: config.server.cors } : {})',
    )
  })
})

describe('static serving hardening (codegen)', () => {
  const node = serverEntry({ adminPrefix: '/admin', apiPrefix: '/api' })
  const shared = adminStaticRoute('/admin')

  it('imports the shared runtime helpers instead of a local MIME map', () => {
    expect(node).toContain("from '@bobbykim/manguito-cms-api/runtime'")
    expect(shared).toContain("from '@bobbykim/manguito-cms-api/runtime'")
  })

  it('admin handlers use resolveStaticFile for containment (no bare resolve+.+rel)', () => {
    expect(node).toContain('resolveStaticFile(adminDir')
    expect(shared).toContain('resolveStaticFile(adminDir')
    expect(node).not.toContain("resolve(adminDir, '.' + rel)")
    expect(shared).not.toContain("resolve(adminDir, '.' + rel)")
  })

  it('uploads are served from the safe-inline allowlist and forced to attachment otherwise', () => {
    expect(node).toContain('SAFE_INLINE_MIME')
    expect(node).toContain('Content-Disposition')
  })

  it('sets no-cache on the admin shell and immutable on hashed assets', () => {
    for (const src of [node, shared]) {
      expect(src).toContain('public, max-age=31536000, immutable')
      expect(src).toContain('no-cache')
    }
  })
})

describe('node server routing (codegen)', () => {
  const node = serverEntry({ adminPrefix: '/admin', apiPrefix: '/api' })

  it("routes to the API with the api runtime's isBackendPath, so GraphQL is reachable", () => {
    // MUTATION: keep the hand-written `path.startsWith(API_PREFIX) ||
    // path.startsWith('/admin/api')` check. /graphql and /graphql/<version>
    // then never reach the API and return 404 under `manguito start`.
    // isBackendPath's own cases are in the api's backend-paths.test.ts.
    expect(node).toMatch(/import \{[^}]*\bisBackendPath\b[^}]*\} from '@bobbykim\/manguito-cms-api\/runtime'/)
    expect(node).toContain('if (isBackendPath(path, { apiPrefix: API_PREFIX, adminPrefix: ADMIN_PREFIX })) {')
    expect(node).not.toContain('path.startsWith(API_PREFIX)')
  })

  it("serves the admin panel only for the admin prefix's own path segments", () => {
    // MUTATION: keep `if (path.startsWith(ADMIN_PREFIX)) {`. /administrator then
    // gets the panel's index.html (#181). isAdminPanelPath's own cases are in
    // the api's backend-paths.test.ts.
    expect(node).toMatch(/import \{[^}]*\bisAdminPanelPath\b[^}]*\} from '@bobbykim\/manguito-cms-api\/runtime'/)
    expect(node).toContain('if (isAdminPanelPath(path, ADMIN_PREFIX)) {')
    expect(node).not.toContain('if (path.startsWith(ADMIN_PREFIX)) {')
  })

  it('gives createCmsApp the admin prefix, so Lambda and Vercel move the admin API too', () => {
    // MUTATION: leave adminPrefix out of appSetup. The generated app then
    // mounts the admin API at /admin/api while the panel calls <prefix>/api.
    expect(appSetup()).toContain('adminPrefix: config.admin.prefix,')
  })
})
