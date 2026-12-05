// ─── Public route path construction ───────────────────────────────────────────
//
// The single place public route paths are built. Registrators must not hardcode
// '/api/...': the prefix is configurable (api.prefix), and the schema-driven
// surface carries a version segment.
//
// The two shapes are separate types on purpose. Content and taxonomy are
// schema-driven and therefore versioned; media and the OpenAPI document are
// not — MediaItem is a fixed shape the schema never touches, so a version
// segment would duplicate byte-identical routes per live version. Keeping them
// in different types makes versioning media UNEXPRESSIBLE rather than merely
// discouraged.

export function normalizePrefix(prefix: string | undefined): string {
  if (prefix === undefined) return '/api'
  const withSlash = prefix.startsWith('/') ? prefix : `/${prefix}`
  const trimmed = withSlash.replace(/\/+$/, '')
  return trimmed === '' ? '/api' : trimmed
}

/** The fixed public surface. Never versioned. */
export type PublicPaths = {
  mediaCollection(): string
  mediaItem(): string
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
    mediaCollection: () => `${prefix}/media`,
    mediaItem: () => `${prefix}/media/:id`,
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

/** The admin surface. Fixed prefix, never versioned, independent of api.prefix. */
export type AdminPaths = {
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

export function createAdminPaths(): AdminPaths {
  const root = '/admin/api'
  return {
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
