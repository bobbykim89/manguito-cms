// The served OpenAPI documents (spec docs/v2/openapi-docs.md §7). app.ts
// loads this module with a dynamic import on the first docs request, so a cold
// start that serves no docs request never loads it or `@hono/zod-openapi`.
//
// Each document is built on its first request and cached: one public
// document, and one admin document per role name (roles are fixed for the
// life of the app). The cache lives in the object this returns, which app.ts
// keeps in createCmsApp's closure, so an app swapped in by `manguito dev`
// starts empty.
import type { RouterRoute } from 'hono/types'
import type { ParsedRole } from '@bobbykim/manguito-cms-core'
import { buildAdminDocument } from './admin-document.js'
import type { DocumentInput, OpenApiDocument } from './document-parts.js'
import { buildPublicDocument } from './public-document.js'

export type OpenApiDocuments = {
  publicDocument(): OpenApiDocument
  adminDocument(role: ParsedRole): OpenApiDocument
}

export function createOpenApiDocuments(input: DocumentInput & { routes: readonly RouterRoute[] }): OpenApiDocuments {
  let publicDoc: OpenApiDocument | undefined
  const adminDocs = new Map<string, OpenApiDocument>()

  return {
    publicDocument: () => (publicDoc ??= buildPublicDocument(input)),
    adminDocument: (role) => {
      const cached = adminDocs.get(role.name)
      if (cached !== undefined) return cached
      const doc = buildAdminDocument(input, role)
      adminDocs.set(role.name, doc)
      return doc
    },
  }
}
