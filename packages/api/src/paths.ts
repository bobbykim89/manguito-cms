// ─── Public route path construction ───────────────────────────────────────────
//
// The single place public route paths are built. Registrators must not hardcode
// '/api/...': the prefix is configurable (api.prefix), and the schema-driven
// surface carries a version segment.
//
// The two shapes are separate types on purpose. Content and taxonomy are
// schema-driven and therefore versioned; the OpenAPI document is not, so a
// version segment would duplicate one document per live version. Keeping them
// in different types makes a versioned fixed route UNEXPRESSIBLE rather than
// merely discouraged. There are no public media routes (ADR api/0017).

function normalizeWithDefault(prefix: string | undefined, fallback: string): string {
  if (prefix === undefined) return fallback
  const withSlash = prefix.startsWith('/') ? prefix : `/${prefix}`
  const trimmed = withSlash.replace(/\/+$/, '')
  return trimmed === '' ? fallback : trimmed
}

export function normalizePrefix(prefix: string | undefined): string {
  return normalizeWithDefault(prefix, '/api')
}

/** `admin.prefix` as the panel and its API are served under. Defaults to `/admin`. */
export function normalizeAdminPrefix(prefix: string | undefined): string {
  return normalizeWithDefault(prefix, '/admin')
}

/** True when `path` is `prefix` itself or lies under it as whole segments. */
export function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

/** GraphQL is mounted outside `api.prefix`: `/graphql`, and `/graphql/<version>` per live version. */
export const GRAPHQL_ROOT = '/graphql'

/** Where uploaded files are served: the local storage adapter builds
 *  `<public_url>/uploads/<key>`, and `manguito dev` and the Node server
 *  `manguito build` generates serve `/uploads/...` before anything else. */
export const UPLOADS_ROOT = '/uploads'

/**
 * The refusal message when two surfaces would share paths, or null when the
 * prefixes are clear. Takes normalized prefixes. Refused:
 * - the admin panel (and its API under `<adminPrefix>/api`) overlapping the
 *   public API or GraphQL;
 * - the admin prefix or the api prefix overlapping `/uploads` (#182).
 *
 * The CLI checks this when it loads the config, so a bad pair stops
 * `manguito build` rather than the deployed server.
 */
export function findPrefixOverlap(apiPrefix: string, adminPrefix: string): string | null {
  const clash = (a: string, b: string) => isUnder(a, b) || isUnder(b, a)
  const adminHitsApi = (admin: string) => clash(admin, apiPrefix) || isUnder(admin, GRAPHQL_ROOT)
  const adminHitsUploads = (admin: string) => clash(admin, UPLOADS_ROOT)
  const apiHitsUploads = clash(apiPrefix, UPLOADS_ROOT)
  // Suggest a default only when following the suggestion clears every refusal.
  const adminExample =
    adminHitsApi('/admin') || adminHitsUploads('/admin') || apiHitsUploads ? '' : ', such as "/admin"'

  if (adminHitsApi(adminPrefix)) {
    return (
      `admin.prefix "${adminPrefix}" overlaps api.prefix "${apiPrefix}" or "${GRAPHQL_ROOT}". ` +
      `Choose an admin prefix outside both${adminExample}.`
    )
  }
  if (adminHitsUploads(adminPrefix)) {
    return (
      `admin.prefix "${adminPrefix}" overlaps "${UPLOADS_ROOT}", where the server serves uploaded files. ` +
      `Choose an admin prefix outside it${adminExample}.`
    )
  }
  if (apiHitsUploads) {
    // The admin prefix already clears /graphql and /uploads here, so "/api"
    // works unless the admin prefix overlaps it.
    const apiExample = clash(adminPrefix, '/api') ? '' : ', such as "/api"'
    return (
      `api.prefix "${apiPrefix}" overlaps "${UPLOADS_ROOT}", where the server serves uploaded files. ` +
      `Choose an api prefix outside it${apiExample}.`
    )
  }
  return null
}

/** Throws `findPrefixOverlap`'s message. A fatal setup error: both prefixes come from the project's config. */
export function assertPrefixesDoNotOverlap(apiPrefix: string, adminPrefix: string): void {
  const overlap = findPrefixOverlap(apiPrefix, adminPrefix)
  if (overlap !== null) throw new Error(overlap)
}

/** The fixed public surface. Never versioned. */
export type PublicPaths = {
  openapi(): string
}

/** The schema-driven public surface. Versioned, or unversioned when `version` is null. */
export type VersionedPaths = {
  collection(basePath: string): string
  item(basePath: string): string
  taxonomyCollection(typeName: string): string
  taxonomyItem(typeName: string): string
}

export function createPublicPaths(prefix: string): PublicPaths {
  return {
    openapi: () => `${prefix}/openapi.json`,
  }
}

/**
 * `version` null means no segment — the unversioned pass, whose paths must be
 * byte-identical to what the app served before versioning existed.
 */
export function createVersionedPaths(prefix: string, version: string | null): VersionedPaths {
  const root = version === null ? prefix : `${prefix}/${version}`
  return {
    collection: (basePath) => `${root}/${basePath}`,
    item: (basePath) => `${root}/${basePath}/:slug`,
    taxonomyCollection: (typeName) => `${root}/taxonomy/${typeName}`,
    taxonomyItem: (typeName) => `${root}/taxonomy/${typeName}/:id`,
  }
}

/**
 * The admin surface: `<admin.prefix>/api`, `/admin/api` by default. Never
 * versioned, independent of api.prefix.
 */
export type AdminPaths = {
  /** `<adminPrefix>/api`, the root every admin route and middleware sits under. */
  root(): string
  authLogin(): string
  authRefresh(): string
  authLogout(): string
  /** The refresh cookie's Path: the browser sends it only to the auth routes. */
  authCookiePath(): string
  config(): string
  schema(): string
  openapi(): string
  contentIndex(): string
  taxonomyIndex(): string
  contentCollection(typeName: string): string
  contentItem(typeName: string): string
  taxonomyCollection(typeName: string): string
  taxonomyItem(typeName: string): string
  mediaCollection(): string
  mediaItem(): string
  mediaUpload(kind: 'image' | 'video' | 'file'): string
  mediaPresignedUrl(): string
  mediaConfirm(): string
  users(): string
  userItem(): string
  userResetPassword(): string
  changePassword(): string
}

export function createAdminPaths(adminPrefix = '/admin'): AdminPaths {
  const root = `${adminPrefix}/api`
  return {
    root: () => root,
    authLogin: () => `${root}/auth/login`,
    authRefresh: () => `${root}/auth/refresh`,
    authLogout: () => `${root}/auth/logout`,
    authCookiePath: () => `${root}/auth`,
    config: () => `${root}/config`,
    schema: () => `${root}/schema`,
    openapi: () => `${root}/openapi.json`,
    contentIndex: () => `${root}/content`,
    taxonomyIndex: () => `${root}/taxonomy`,
    contentCollection: (typeName) => `${root}/content/${typeName}`,
    contentItem: (typeName) => `${root}/content/${typeName}/:id`,
    taxonomyCollection: (typeName) => `${root}/taxonomy/${typeName}`,
    taxonomyItem: (typeName) => `${root}/taxonomy/${typeName}/:id`,
    mediaCollection: () => `${root}/media`,
    mediaItem: () => `${root}/media/:id`,
    mediaUpload: (kind) => `${root}/media/${kind}`,
    mediaPresignedUrl: () => `${root}/media/presigned-url`,
    mediaConfirm: () => `${root}/media/confirm/:id`,
    users: () => `${root}/users`,
    userItem: () => `${root}/users/:id`,
    userResetPassword: () => `${root}/users/:id/reset-password`,
    changePassword: () => `${root}/users/change-password`,
  }
}
