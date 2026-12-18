import { describe, it, expect } from 'vitest'
import {
  assertPrefixesDoNotOverlap,
  createAdminPaths,
  createPublicPaths,
  createVersionedPaths,
  findPrefixOverlap,
  normalizeAdminPrefix,
  normalizePrefix,
} from '../paths'

describe('normalizePrefix', () => {
  it('defaults to /api', () => {
    expect(normalizePrefix(undefined)).toBe('/api')
  })

  it('adds a leading slash', () => {
    expect(normalizePrefix('content')).toBe('/content')
  })

  it('strips a trailing slash', () => {
    expect(normalizePrefix('/content/')).toBe('/content')
  })

  it('collapses a bare slash to the default', () => {
    expect(normalizePrefix('/')).toBe('/api')
  })
})

describe('createVersionedPaths', () => {
  it('inserts the version segment after the prefix', () => {
    const p = createVersionedPaths('/api', 'v2')
    expect(p.collection('blog')).toBe('/api/v2/blog')
    expect(p.item('blog')).toBe('/api/v2/blog/:slug')
    expect(p.taxonomyCollection('taxonomy--tag')).toBe('/api/v2/taxonomy/taxonomy--tag')
    expect(p.taxonomyItem('taxonomy--tag')).toBe('/api/v2/taxonomy/taxonomy--tag/:id')
  })

  it('omits the segment entirely when the version is null', () => {
    // The unversioned pass uses this, and its paths must be byte-identical to
    // what the app served before versioning existed — otherwise every existing
    // consumer breaks.
    const p = createVersionedPaths('/api', null)
    expect(p.collection('blog')).toBe('/api/blog')
    expect(p.item('blog')).toBe('/api/blog/:slug')
    expect(p.taxonomyCollection('taxonomy--tag')).toBe('/api/taxonomy/taxonomy--tag')
    expect(p.taxonomyItem('taxonomy--tag')).toBe('/api/taxonomy/taxonomy--tag/:id')
  })

  it('honours a custom prefix', () => {
    const p = createVersionedPaths('/content-api', 'v1')
    expect(p.collection('blog')).toBe('/content-api/v1/blog')
  })
})

describe('createPublicPaths', () => {
  it('keeps only the fixed surface, which never takes a version', () => {
    const p = createPublicPaths('/api')
    expect(p.openapi()).toBe('/api/openapi.json')
  })

  it('does not expose the schema-driven builders', () => {
    // The split is the enforcement: versioning the OpenAPI document must be
    // unexpressible, not merely discouraged. If these ever reappear here, a
    // caller can accidentally build a versioned fixed path.
    const p = createPublicPaths('/api') as Record<string, unknown>
    expect(p['collection']).toBeUndefined()
    expect(p['taxonomyCollection']).toBeUndefined()
  })
})

describe('createAdminPaths', () => {
  const p = createAdminPaths()

  it('builds every admin route path', () => {
    // MUTATION: contentCollection returning `/admin/api/${typeName}` (the generated file's bug)
    expect(p.contentIndex()).toBe('/admin/api/content')
    expect(p.taxonomyIndex()).toBe('/admin/api/taxonomy')
    expect(p.contentCollection('content--post')).toBe('/admin/api/content/content--post')
    expect(p.contentItem('content--post')).toBe('/admin/api/content/content--post/:id')
    expect(p.taxonomyCollection('taxonomy--tag')).toBe('/admin/api/taxonomy/taxonomy--tag')
    expect(p.taxonomyItem('taxonomy--tag')).toBe('/admin/api/taxonomy/taxonomy--tag/:id')
    expect(p.mediaCollection()).toBe('/admin/api/media')
    expect(p.mediaItem()).toBe('/admin/api/media/:id')
    expect(p.mediaUpload('video')).toBe('/admin/api/media/video')
    expect(p.mediaPresignedUrl()).toBe('/admin/api/media/presigned-url')
    expect(p.mediaConfirm()).toBe('/admin/api/media/confirm/:id')
    expect(p.users()).toBe('/admin/api/users')
    expect(p.userItem()).toBe('/admin/api/users/:id')
    expect(p.userResetPassword()).toBe('/admin/api/users/:id/reset-password')
    expect(p.changePassword()).toBe('/admin/api/users/change-password')
  })
})

describe('normalizeAdminPrefix', () => {
  it('defaults to /admin, not the api default', () => {
    // MUTATION: reuse normalizePrefix, which falls back to /api.
    expect(normalizeAdminPrefix(undefined)).toBe('/admin')
    expect(normalizeAdminPrefix('')).toBe('/admin')
    expect(normalizeAdminPrefix('/')).toBe('/admin')
  })

  it('adds a leading slash and strips trailing ones', () => {
    expect(normalizeAdminPrefix('dashboard')).toBe('/dashboard')
    expect(normalizeAdminPrefix('/dashboard//')).toBe('/dashboard')
  })
})

describe('createAdminPaths under a custom prefix', () => {
  it('roots the admin API at <adminPrefix>/api, and at /admin/api by default', () => {
    // MUTATION: ignore the argument and keep the fixed /admin/api root.
    expect(createAdminPaths('/dashboard').contentIndex()).toBe('/dashboard/api/content')
    expect(createAdminPaths().changePassword()).toBe('/admin/api/users/change-password')
  })
})

describe('assertPrefixesDoNotOverlap', () => {
  it.each([
    ['/api', '/api'],
    ['/api', '/api/admin'],
    ['/cms/api', '/cms'],
    ['/api', '/graphql'],
    ['/api', '/graphql/admin'],
  ])('refuses api.prefix %s with admin.prefix %s, naming both', (api, admin) => {
    // MUTATION: check equality only, so a nested prefix or /graphql passes.
    expect(() => assertPrefixesDoNotOverlap(api, admin)).toThrow(api)
    expect(() => assertPrefixesDoNotOverlap(api, admin)).toThrow(admin)
  })

  it.each([
    ['/api', '/dashboard'],
    ['/api', '/apiary'],
    ['/api', '/admin'],
  ])('accepts an admin prefix outside both, as the message says (%s, %s)', (api, admin) => {
    // MUTATION: a bare startsWith, which rejects /apiary next to /api.
    expect(() => assertPrefixesDoNotOverlap(api, admin)).not.toThrow()
  })

  it('suggests "/admin" only when "/admin" itself would not overlap', () => {
    // MUTATION: always suggest "/admin". With api.prefix /admin/content,
    // following that suggestion would hit this same error.
    expect(() => assertPrefixesDoNotOverlap('/api', '/api')).toThrow('such as "/admin"')
    expect(() => assertPrefixesDoNotOverlap('/admin/content', '/admin/content')).toThrow(/^(?!.*such as).*$/s)
    expect(() => assertPrefixesDoNotOverlap('/admin', '/admin')).toThrow(/^(?!.*such as).*$/s)
  })
})

// /uploads is where uploaded files are served (#182): the local adapter builds
// <public_url>/uploads/<key>, and manguito dev and the built Node server serve
// /uploads/... from the uploads directory.
describe('assertPrefixesDoNotOverlap — /uploads', () => {
  it.each([
    ['/api', '/uploads'],
    ['/api', '/uploads/admin'],
  ])('refuses api.prefix %s with admin.prefix %s, naming the admin prefix and /uploads', (api, admin) => {
    // MUTATION: drop the admin prefix's /uploads check. The admin panel is then
    // shadowed by the uploads handler, which runs first.
    expect(() => assertPrefixesDoNotOverlap(api, admin)).toThrow(`admin.prefix "${admin}" overlaps "/uploads"`)
  })

  it.each([
    ['/uploads', '/admin'],
    ['/uploads/v1', '/admin'],
  ])('refuses api.prefix %s with admin.prefix %s, naming the api prefix and /uploads', (api, admin) => {
    // MUTATION: drop the api prefix's /uploads check. Every uploaded file then
    // reaches the API, which runs first, and 404s.
    expect(() => assertPrefixesDoNotOverlap(api, admin)).toThrow(`api.prefix "${api}" overlaps "/uploads"`)
  })

  it('accepts prefixes that only start with the letters of /uploads', () => {
    // MUTATION: a bare startsWith, which refuses /uploader.
    expect(() => assertPrefixesDoNotOverlap('/uploadsapi', '/uploader')).not.toThrow()
  })

  it('suggests a prefix only when following the suggestion clears the error', () => {
    // MUTATION: always suggest the default. With api.prefix /uploads, moving
    // the admin prefix to /admin still leaves the api refusal, and with
    // admin.prefix /api, moving the api prefix to /api overlaps it.
    expect(() => assertPrefixesDoNotOverlap('/api', '/uploads')).toThrow('such as "/admin"')
    expect(() => assertPrefixesDoNotOverlap('/api', '/admin')).not.toThrow()
    expect(() => assertPrefixesDoNotOverlap('/uploads', '/admin')).toThrow('such as "/api"')
    expect(() => assertPrefixesDoNotOverlap('/uploads', '/uploads/admin')).toThrow(/^(?!.*such as).*$/s)
    expect(() => assertPrefixesDoNotOverlap('/uploads', '/api')).toThrow(/^(?!.*such as).*$/s)
  })
})

describe('findPrefixOverlap', () => {
  it('returns the refusal message for overlapping prefixes, and null for a clear pair', () => {
    // MUTATION: always return null, so the CLI lets an overlapping config build and deploy.
    expect(findPrefixOverlap('/api', '/api/admin')).toContain('admin.prefix "/api/admin" overlaps api.prefix "/api"')
    expect(findPrefixOverlap('/api', '/dashboard')).toBeNull()
  })
})
