import { Hono } from 'hono'
import type { Handler, MiddlewareHandler } from 'hono'
import { sql } from 'drizzle-orm'
import type { StorageAdapter, SchemaRegistry, ParsedContentType, ParsedTaxonomyType, ParsedParagraphType, ResolvedRateLimitConfig, CorsConfig, ResolvedGraphQLConfig } from '@bobbykim/manguito-cms-core'
import type { DrizzlePostgresInstance } from '@bobbykim/manguito-cms-db'
import { createCorsMiddleware } from './middleware/cors.js'
import { createSecurityHeadersMiddleware } from './middleware/security-headers.js'
import { errorHandler } from './middleware/error.js'
import { createAuthMiddleware } from './middleware/auth.js'
import { createMustChangePasswordCheck } from './middleware/must-change-password.js'
import { createPermissionMiddleware, type AuthUser } from './middleware/permission.js'
import { createHierarchyMiddleware } from './middleware/hierarchy.js'
import { resolveListRateLimit } from './middleware/rate-limit.js'
import { buildRolesRegistry } from './auth/registry.js'
import { createProgrammaticResolver, validateResolverBindings, type ResolverMap } from './programmatic/resolve.js'
import { registerPublicContentRoutes } from './routes/content.js'
import { registerPublicMediaRoutes } from './routes/media.js'
import { registerAdminContentRoutes } from './routes/admin/content.js'
import { registerAdminMediaRoutes } from './routes/admin/media.js'
import { registerAuthRoutes } from './routes/admin/auth.js'
import { registerUserRoutes } from './routes/admin/users.js'
import { registerConfigRoute } from './routes/admin/config.js'
import { registerSchemaRoute } from './routes/admin/schema.js'
import { createDrizzleContentRepository } from './repositories/content.js'
import { buildRelationsMap } from './relations.js'
import { createMediaRepository } from './repositories/media.js'
import { createMediaReferenceCounter } from './media-usage.js'
import { createFieldKeyMap, type FieldKeyMap } from './field-keys.js'
import { SORTABLE_FIELDS } from './routes/query-params.js'
import { buildProjectors, type Projectors } from './projector.js'
import {
  normalizePrefix,
  normalizeAdminPrefix,
  assertPrefixesDoNotOverlap,
  createAdminPaths,
  createPublicPaths,
  type VersionedPaths,
} from './paths.js'
import { buildVersionSurface, classifyVersion, deprecationHeaders, type BakedVersionModel } from './versions.js'
import type { OpenApiDocuments } from './openapi/handler.js'

export type CreateCmsAppOptions = {
  /** CMS display name shown in GET <admin root>/config. Defaults to 'Manguito CMS'. */
  name?: string
  prefix?: string
  /**
   * The admin panel's prefix (`admin.prefix`). The admin API is mounted at
   * `<adminPrefix>/api`. Normalized with normalizeAdminPrefix; defaults to
   * `/admin`. Must not overlap `prefix` or `/graphql`: createCmsApp throws.
   */
  adminPrefix?: string
  storage: StorageAdapter
  registry: SchemaRegistry
  db: DrizzlePostgresInstance
  media?: {
    /** Optional upload size cap in bytes. Returned by GET <admin root>/config for client-side UX validation. */
    max_file_size?: number
  }
  rateLimit?: ResolvedRateLimitConfig
  cors?: CorsConfig
  /** Programmatic field resolvers, keyed `${schema}::${field}`. */
  resolvers?: ResolverMap
  /** GraphQL module config (resolved). When enabled, mounts `/graphql` (and one `/graphql/<version>` per live version) via `app.all`. */
  graphql?: ResolvedGraphQLConfig
  /**
   * The baked version model — what `manguito build` writes into
   * .manguito/version-model.ts. When absent, the app behaves exactly as it
   * did before versioning existed: one unversioned pass at the current
   * schema, no version routes, no deprecation headers, no catch-all.
   */
  versions?: BakedVersionModel
}

export interface ManguitoCmsAPIAdapter {
  readonly prefix: string
  readonly app: Hono
}

/**
 * Every exact route path one version's public surface registers — the two
 * meta-list endpoints, one entry per content type (its collection, plus its
 * item route unless `only_one`), and a collection/item pair per taxonomy
 * type. Mirrors `registerPublicContentRoutes`' own enumeration exactly,
 * because the deprecation-header middleware must attach to precisely these
 * paths — never a `${prefix}/*` wildcard, which would also catch
 * `/api/media` where "pin a version" is meaningless.
 */
function versionRoutePaths(registry: SchemaRegistry, paths: VersionedPaths): string[] {
  const out: string[] = [paths.collection('content'), paths.collection('taxonomy')]
  for (const ct of Object.values(registry.content_types) as ParsedContentType[]) {
    out.push(paths.collection(ct.default_base_path))
    if (!ct.only_one) out.push(paths.item(ct.default_base_path))
  }
  for (const tt of Object.values(registry.taxonomy_types) as ParsedTaxonomyType[]) {
    out.push(paths.taxonomyCollection(tt.name), paths.taxonomyItem(tt.name))
  }
  return out
}

const MISSING_STORAGE_ERROR = `✗ api.storage is required but not configured.
  Add a storage adapter to your manguito.config.ts:

  api: createAPIAdapter({
    storage: createLocalAdapter(),   // dev
    // storage: createS3Adapter({ bucket: '...', region: '...' })  // production
  })

Exiting.`

export function createCmsApp(options: CreateCmsAppOptions): ManguitoCmsAPIAdapter {
  if (!options.storage) {
    throw new Error(MISSING_STORAGE_ERROR)
  }

  const prefix = normalizePrefix(options.prefix)
  const adminPrefix = normalizeAdminPrefix(options.adminPrefix)
  assertPrefixesDoNotOverlap(prefix, adminPrefix)
  const adminPaths = createAdminPaths(adminPrefix)
  const publicPaths = createPublicPaths(prefix)
  const { storage, registry, db, rateLimit, media, cors } = options
  const cmsName = options.name ?? 'Manguito CMS'
  const maxFileSize = media?.max_file_size

  // Build roles registry — throws immediately if roles are missing or invalid.
  // The server must not start with a broken registry.
  const rolesRegistry = buildRolesRegistry(registry.roles.roles)

  // Validate programmatic-field bindings at startup (throws on mismatch, like
  // the storage/roles checks above). Undefined resolvers ⇒ empty map.
  const resolverMap = options.resolvers ?? new Map()
  validateResolverBindings(registry, resolverMap)
  const programmaticResolver = createProgrammaticResolver(resolverMap)

  const app = new Hono()

  // Security headers for all routes — registered before CORS so normal and
  // CORS-handled responses carry the conservative defaults. Responses produced
  // by app.onError (thrown errors) bypass this middleware's post-next step;
  // those are JSON error envelopes with no clickjacking/XSS surface. CSP
  // connect-src is derived from the storage adapter: presigned uploads go
  // browser→storage directly, so that host must be allowlisted.
  // The GraphiQL explorer (dev-only by default) boots from a CDN bundle plus
  // inline scripts, which the strict script-src blocks — so when it is enabled
  // the /graphql subtree (the unversioned endpoint plus every /graphql/vN
  // mount below) gets a relaxed CSP (ADR api/0010).
  const uploadOrigins = storage.getUploadOrigins?.() ?? []
  const graphiqlEnabled = options.graphql?.enabled === true && options.graphql.graphiql === true
  app.use(
    '*',
    createSecurityHeadersMiddleware({
      connectSrc: uploadOrigins,
      ...(graphiqlEnabled && { graphiqlPath: '/graphql' }),
    }),
  )

  // CORS for all routes
  app.use('*', createCorsMiddleware(cors ?? { origin: '*', enabled: true }))
  app.onError(errorHandler)

  // Rate limiter for public list endpoints — threaded into route registrators,
  // applied only to paginated collection routes (not single-item lookups).
  // `undefined` when disabled via rateLimit.findAll === '*'.
  const listRateLimit = resolveListRateLimit(rateLimit)

  // ── Middleware factories — all close over rolesRegistry built once at startup ──

  const authMiddleware = createAuthMiddleware(db)
  const requirePermission = createPermissionMiddleware(rolesRegistry)

  const getUserRole = async (userId: string): Promise<string | null> => {
    const result = await db.execute(
      sql`SELECT r.name AS role
          FROM users u
          JOIN roles r ON r.id = u.role_id
          WHERE u.id = ${userId}
          LIMIT 1`
    )
    return (result.rows[0] as { role: string } | undefined)?.role ?? null
  }

  const requireHierarchy = createHierarchyMiddleware(rolesRegistry, getUserRole)

  // ── Field key maps ──────────────────────────────────────────────────────────
  //
  // One per content, taxonomy AND paragraph type, built once at startup, keyed
  // by machine name. Throws on a label / column collision — the server must not
  // boot with an ambiguous mapping.
  //
  // Paragraph types belong in the same object as the other two, not a sidecar:
  // both consumers index it by machine name over a key space that includes
  // them. `buildProjectors` walks `registry.paragraph_types` to project
  // paragraph children, and `graphql/schema.ts`'s `buildObjectType` runs over
  // paragraph types too — so a programmatic field on a paragraph type needs its
  // map here to be handed a label-keyed record, exactly like one on a content
  // type. Every other GraphQL field resolves per field by column and is
  // indifferent to this map.
  const fieldKeyMaps: Record<string, FieldKeyMap> = Object.fromEntries([
    ...Object.entries(registry.content_types).map(([typeName, ct]) => [
      typeName,
      createFieldKeyMap((ct as ParsedContentType).fields),
    ]),
    ...Object.entries(registry.taxonomy_types).map(([typeName, tt]) => [
      typeName,
      createFieldKeyMap((tt as ParsedTaxonomyType).fields),
    ]),
    ...Object.entries(registry.paragraph_types).map(([typeName, pt]) => [
      typeName,
      createFieldKeyMap((pt as ParsedParagraphType).fields),
    ]),
  ])

  // Recursive outbound projection. Every read response is projected through
  // this rather than through a bare toLabels.
  const projectors: Projectors = buildProjectors(registry, fieldKeyMaps)

  // Maps SORTABLE_FIELDS' labels to this type's storage columns, so the
  // repository can validate sort_by against columns once the route has mapped
  // it. Identity for a schema where no field declares its own `column:` — but
  // a field can already declare one (this branch's own fixtures rely on it),
  // so this map can diverge even without schema versioning being involved.
  //
  // A label absent from this map is EXCLUDED, not passed through as a bogus
  // literal: `columnFor` only returns undefined for a label this type has no
  // field for at all (SORTABLE_FIELDS is shared across every type), or a
  // system field (id/slug/created_at/...), which is not part of the
  // field-key map but is still legitimately sortable — its column IS its own
  // name. Anything else unresolved has no business in the repository's
  // sortable-columns allow-set. Mirrors versions.ts's per-version copy of
  // this same function exactly — kept duplicated rather than shared, since
  // this one always reads the top-level (current-only) `fieldKeyMaps`.
  const sortableColumnsFor = (typeName: string): Set<string> => {
    const map = fieldKeyMaps[typeName]!
    const type = registry.content_types[typeName] ?? registry.taxonomy_types[typeName]
    const systemFieldNames = new Set((type?.system_fields ?? []).map((f) => f.name))
    const out = new Set<string>()
    for (const label of SORTABLE_FIELDS) {
      const column = map.columnFor(label)
      if (column !== undefined) out.add(column)
      else if (systemFieldNames.has(label)) out.add(label)
    }
    return out
  }

  // ── Repositories ──────────────────────────────────────────────────────────────

  const contentRepos = Object.fromEntries(
    Object.entries(registry.content_types).map(([typeName, ct]) => [
      typeName,
      createDrizzleContentRepository(db, (ct as ParsedContentType).db.table_name, {
        sortableColumns: sortableColumnsFor(typeName),
      }),
    ])
  )
  const taxonomyRepos = Object.fromEntries(
    Object.entries(registry.taxonomy_types).map(([typeName, tt]) => [
      typeName,
      createDrizzleContentRepository(db, (tt as ParsedTaxonomyType).db.table_name, {
        sortableColumns: sortableColumnsFor(typeName),
      }),
    ])
  )
  const repos = { ...contentRepos, ...taxonomyRepos }
  const mediaRepo = createMediaRepository(db, registry)
  // Embedded media in public reads carry the derived count too. A counter holds
  // no state, so this one and the media repository's are interchangeable.
  const mediaCounter = createMediaReferenceCounter(db, registry)

  // ── Public repo factory ──────────────────────────────────────────────────────
  //
  // Relation resolution (?include=, always-resolved media) is wired only for
  // the public read API. Admin routes reuse `repos` above and must keep
  // receiving raw foreign-key IDs back from findOne/update — the edit forms
  // (e.g. MediaUpload.vue) expect a plain ID string, not a resolved object.
  //
  // Passed as `makeRepo` into `buildVersionSurface` below — once per live
  // version, plus once more for the unversioned pass — so every version of
  // the public surface keeps this same relation-resolution distinction.
  // Relations are keyed by field name and derived from the registry's own
  // (current) fields, which describe STRUCTURE (foreign keys, junction
  // tables) rather than a version's exposed labels — nested/related content
  // follows current's shape on every version, by design, same as paragraph
  // fields (see versions.ts). Only the field-key mapping varies per version.
  const makeRepo = (typeName: string, tableName: string, sortableColumns: Set<string>) => {
    const type = registry.content_types[typeName] ?? registry.taxonomy_types[typeName]
    return createDrizzleContentRepository(db, tableName, {
      relations: buildRelationsMap(type!.fields, registry),
      publishedRelations: true,
      sortableColumns,
      mediaCounter,
    })
  }

  // ── Auth routes registered directly on app BEFORE the blanket use() calls ───────
  //
  // registerAuthRoutes uses full paths (<admin root>/auth/login etc.). Mounting via
  // app.route('<admin root>/auth', subRouter) would strip that prefix and make the
  // routes unreachable, so we register directly on app.
  //
  // In Hono, handlers registered before a use() call are reached first. A route
  // handler that returns a Response does not call next(), so the blanket
  // authMiddleware registered below never runs for matched auth paths.
  registerAuthRoutes(app, db, adminPaths)

  // ── Blanket middleware for all <admin root>/* (registered after auth routes) ──
  app.use(`${adminPaths.root()}/*`, authMiddleware)
  app.use(`${adminPaths.root()}/*`, createMustChangePasswordCheck(adminPaths.changePassword()))

  // ── OpenAPI documents (spec docs/v2/openapi-docs.md §7) ─────────────────────
  //
  // Loaded via a DYNAMIC import on the first docs request, so a cold start
  // that serves no docs request never loads the builder or `@hono/zod-openapi`.
  // The promise, and with it the document cache, lives in this closure: an app
  // swapped in by `manguito dev` starts with an empty cache. `app.routes` is
  // read at that first request, when every route is registered. A failed
  // import is not cached: that request answers 500 through errorHandler, and
  // the next docs request tries the import again.
  let docs: Promise<OpenApiDocuments> | undefined
  const openApiDocuments = () =>
    (docs ??= import('./openapi/handler.js')
      .then((m) =>
        m.createOpenApiDocuments({
          registry,
          prefix,
          adminPrefix,
          name: cmsName,
          rateLimited: listRateLimit !== undefined,
          programmaticReturns: new Map(
            [...resolverMap].flatMap(([key, def]) => (def.returns ? [[key, def.returns] as const] : []))
          ),
          routes: app.routes,
        })
      )
      .catch((err: unknown) => {
        docs = undefined
        throw err
      }))

  app.get(publicPaths.openapi(), async (c) => c.json((await openApiDocuments()).publicDocument()))
  // Admin document — auth covered by the blanket use() above. It lists only
  // the routes the caller's role may call; a role the registry does not know
  // is refused the way createPermissionMiddleware refuses it.
  app.get(adminPaths.openapi(), async (c) => {
    const user = (c as unknown as { get(k: 'user'): AuthUser | undefined }).get('user')
    const role = user ? rolesRegistry[user.role] : undefined
    if (!role) {
      return c.json({ ok: false, error: { code: 'INSUFFICIENT_PERMISSION', message: 'Insufficient permission' } }, 403)
    }
    return c.json((await openApiDocuments()).adminDocument(role))
  })

  // ── Public routes ─────────────────────────────────────────────────────────────
  //
  // A project that never cut a version gets the identity model, so the
  // unversioned pass below is the only registration and behaviour is
  // unchanged from before versioning existed.
  const model: BakedVersionModel = options.versions ?? {
    current: 'v1',
    live: ['v1'],
    projections: {},
  }

  // One pass per live version, then one unversioned pass at the latest.
  const passes: Array<{ version: string | null; projectionVersion: string }> = [
    ...(options.versions !== undefined
      ? model.live.map((v) => ({ version: v, projectionVersion: v }))
      : []),
    { version: null, projectionVersion: model.current },
  ]

  for (const pass of passes) {
    const surface = buildVersionSurface({ ...pass, prefix, registry, model, makeRepo })
    const headers = deprecationHeaders({
      requested: pass.version,
      model,
      // The version root, with no trailing slash — never
      // createVersionedPaths(prefix, model.current).collection(''), which
      // would yield `${prefix}/${model.current}/` in every Link header.
      successor: `${prefix}/${model.current}`,
    })
    // Header middleware registers on this pass's exact paths — never a
    // ${prefix}/* wildcard, which would also catch /api/media where "pin a
    // version" is meaningless, and would need a guard kept in sync with the
    // catch-all's.
    if (headers !== null) {
      const attachDeprecationHeaders: MiddlewareHandler = async (c, next) => {
        await next()
        for (const [key, value] of Object.entries(headers)) c.res.headers.set(key, value)
      }
      for (const path of versionRoutePaths(registry, surface.paths)) {
        app.use(path, attachDeprecationHeaders)
      }
    }
    // The top-level `projectors` are current's (built from the registry), and
    // are what a programmatic resolver reads on every version.
    registerPublicContentRoutes(app, registry, surface.repos, surface.projectors, surface.paths, listRateLimit, programmaticResolver, projectors)
  }

  // Registered last. Only ever reached by a request that matched no live
  // version's routes. `not-a-version` falls through, which is what protects
  // /api/media/:id — order-independent rather than dependent on registration
  // sequence.
  //
  // That order-independence is specifically about a SEGMENT that merely
  // isn't version-shaped, like 'media'. A content type whose own
  // `default_base_path` happens to LOOK version-shaped (e.g. a base path of
  // 'v2') is protected by registration order instead: every pass above
  // (every live version's, plus the unversioned one) registers that type's
  // concrete routes before this catch-all is ever added, and Hono matches in
  // registration order — so a request for that path is already answered
  // long before `classifyVersion` would get a chance to misread its first
  // segment as a version number.
  if (options.versions !== undefined) {
    app.all(`${prefix}/:version/*`, async (c, next) => {
      const kind = classifyVersion(c.req.param('version'), model)
      if (kind === 'not-a-version' || kind === 'live') return next()
      const live = model.live.join(', ')
      return kind === 'retired'
        ? c.json(
            {
              ok: false,
              error: {
                code: 'VERSION_RETIRED',
                message: `Version ${c.req.param('version')} is no longer served. Live versions: ${live}.`,
              },
            },
            410
          )
        : c.json(
            {
              ok: false,
              error: {
                code: 'VERSION_NOT_FOUND',
                message: `No version ${c.req.param('version')} is served. Live versions: ${live}.`,
              },
            },
            404
          )
    })
  }

  registerPublicMediaRoutes(app, mediaRepo, publicPaths, listRateLimit)

  // ── GraphQL (opt-in) ──────────────────────────────────────────────────────────
  //
  // Loaded via a DYNAMIC import so `graphql`/`graphql-yoga` never load unless a
  // consumer opts in — the `.` entry (this file) must stay free of a static
  // dependency on the graphql/ subpath (ADR api/0006). The import kicks off
  // immediately (schema-building and Armor-plugin setup are synchronous once the
  // module is loaded; only the `import()` itself is async), and any request that
  // lands on /graphql before it resolves awaits the same in-flight promise —
  // there's a single shared `ready` promise, never a re-import per request.
  // Unauthenticated by design: it sits alongside /api/*, not behind the
  // <admin root>/* auth middleware registered above, and only ever reads through
  // `makeGraphqlRepo` (published-only, same as the REST public routes).
  //
  // `buildGraphQLSchema` can throw synchronously (e.g. a GraphQL type-name
  // collision between a content type and a taxonomy type) for any ONE
  // version's schema. Each version below builds inside its own try/catch, so
  // that throw is contained to that version's mount returning a 500 — it
  // does not take any other live version's endpoint down with it, and does
  // NOT reject the shared `ready` promise (the try/catch swallows it first).
  // The outer `.catch` attached to `ready` covers a narrower failure: the
  // dynamic `import()` itself rejecting (e.g. the graphql/ module failing to
  // load at all) — a case no per-version try/catch can reach, since it
  // happens before any version's schema-building code even runs. Either way
  // the rejection is HANDLED here: an unhandled one would otherwise crash the
  // entire Node process at startup, taking down all REST routes with it,
  // regardless of whether any client ever hits /graphql.
  if (options.graphql?.enabled) {
    const gqlOptions = options.graphql

    // GraphQL resolves relations lazily, per selected field, through its own
    // request-scoped dataloaders — so its repos must NOT resolve relations
    // eagerly the way `makeRepo` does. Reusing that factory is actively wrong:
    // its eager pass overwrites a media field's column (the FK column and the
    // field share a name) with the resolved media object, and the dataloader
    // then reads that object back where a UUID is expected.
    //
    // Still public reads: every GraphQL resolver passes `published_only: true`
    // and the dataloaders filter relation targets by published (ADR api/0002).
    // Kept a separate factory from the admin `repos` so a future change there
    // can never silently widen the public surface.
    //
    // They do take `sortableColumns`, like every other repo here: the GraphQL
    // sort enum's values are a schema field's LABELS, which `collectionResolver`
    // maps to columns before calling findMany — and this commit makes that
    // mapping per-version, since `sortableColumnsFor` (via `buildVersionSurface`)
    // now reads each version's OWN field-key map, not just current's.
    const makeGraphqlRepo = (_typeName: string, tableName: string, sortableColumns: Set<string>) =>
      createDrizzleContentRepository(db, tableName, { sortableColumns })

    // The same pass list the REST loop uses: one per live version when
    // versioning is configured, then the unversioned pass at current.
    const gqlPasses: Array<{ version: string | null; projectionVersion: string }> = [
      ...(options.versions !== undefined
        ? model.live.map((v) => ({ version: v, projectionVersion: v }))
        : []),
      { version: null, projectionVersion: model.current },
    ]

    type GqlMount = { path: string; version: string | null; handler: Handler | null; error: unknown }
    const mounts: GqlMount[] = gqlPasses.map((pass) => ({
      path: pass.version === null ? '/graphql' : `/graphql/${pass.version}`,
      version: pass.version,
      handler: null,
      error: null,
    }))

    // Loaded via a DYNAMIC import so `graphql`/`graphql-yoga` never load unless
    // a consumer opts in — the `.` entry must stay free of a static dependency
    // on the graphql/ subpath (ADR api/0006). One shared `ready` promise, never
    // a re-import per request.
    const ready = import('./graphql/handler.js')
      .then(({ createGraphQLHandler }) => {
        gqlPasses.forEach((pass, i) => {
          const mount = mounts[i]!
          // Each version builds inside its OWN try/catch. A synchronous throw
          // from one version's schema (e.g. a type-name collision) must not
          // reject the shared promise and take every other version's endpoint
          // down with it.
          try {
            const surface = buildVersionSurface<unknown>({
              ...pass,
              prefix,
              registry,
              model,
              makeRepo: makeGraphqlRepo,
            })
            // Hoisted into locals and spread under their own guards.
            // `noUncheckedIndexedAccess` makes each index
            // `VersionProjection | undefined`, and
            // `exactOptionalPropertyTypes` then rejects assigning that to an
            // optional property — a present-and-undefined key. This is also
            // why no `options.versions` check is needed: with versioning off
            // `model.projections` is `{}`, so both are absent and the handler
            // builds from the registry, exactly the pre-versioning behaviour.
            const projection = model.projections[pass.projectionVersion]
            const currentProjection = model.projections[model.current]

            mount.handler = createGraphQLHandler(
              registry,
              surface.repos,
              surface.fieldKeyMaps,
              programmaticResolver,
              db,
              gqlOptions,
              {
                endpoint: mount.path,
                currentVersion: model.current,
                ...(projection !== undefined && { projection }),
                ...(currentProjection !== undefined && { currentProjection }),
                currentFieldKeyMaps: fieldKeyMaps,
              }
            )
          } catch (err) {
            mount.error = err
            const message = err instanceof Error ? err.message : String(err)
            process.stderr.write(
              `✗ GraphQL schema failed to initialize for ${mount.path}; it will return 500. ${message}\n`
            )
          }
        })
      })
      .catch((err: unknown) => {
        // The import itself failed, so nothing can serve. Caught so the
        // rejection is HANDLED: an unhandled one would crash the whole process
        // at startup, taking every REST route with it.
        for (const m of mounts) m.error = err
        const message = err instanceof Error ? err.message : String(err)
        const paths = mounts.map((m) => m.path).join(', ')
        process.stderr.write(`✗ GraphQL module failed to load; ${paths} will return 500. ${message}\n`)
      })

    const invokeFor =
      (mount: GqlMount): Handler =>
      async (c) => {
        if (!mount.handler && !mount.error) await ready
        if (!mount.handler) {
          return c.json(
            { ok: false, error: { code: 'GRAPHQL_INIT_FAILED', message: 'GraphQL schema failed to initialize' } },
            500
          )
        }
        return mount.handler(c, async () => {})
      }

    // Reuses the REST helper, so the two surfaces stay diagnosable the same
    // way — including its decision not to nag a project that never opted into
    // versioning. Registered BEFORE the route handlers below: Hono matches in
    // registration order and a handler terminates the chain, so middleware
    // added afterwards would never run.
    for (const mount of mounts) {
      const headers = deprecationHeaders({
        requested: mount.version,
        model,
        successor: `/graphql/${model.current}`,
      })
      if (headers === null) continue
      const attach: MiddlewareHandler = async (c, next) => {
        await next()
        for (const [key, value] of Object.entries(headers)) c.res.headers.set(key, value)
      }
      app.use(mount.path, attach)
    }

    // Concrete paths registered before the catch-all below, but unlike the
    // REST surface this ordering is NOT load-bearing here: the catch-all
    // `return next()`s for any live version, so Hono falls through to the
    // mount handler regardless of which was registered first (confirmed by
    // moving the catch-all before this loop — every test stayed green). What
    // IS load-bearing, and is tested, is the deprecation-header middleware's
    // ordering above: it must run before the mount handlers so it can attach
    // headers to the response they produce.
    for (const mount of mounts) {
      if (listRateLimit) app.all(mount.path, listRateLimit, invokeFor(mount))
      else app.all(mount.path, invokeFor(mount))
    }

    // Registered last, so it is only reached by a request that matched no live
    // version's endpoint above. `not-a-version` falls through, which keeps the
    // guard from claiming any non-version segment under /graphql.
    if (options.versions !== undefined) {
      app.all('/graphql/:version', async (c, next) => {
        const segment = c.req.param('version')
        const kind = classifyVersion(segment, model)
        if (kind === 'not-a-version' || kind === 'live') return next()

        const live = model.live.join(', ')
        // GraphQL's own error shape, not the { ok, error } envelope: the caller
        // is a GraphQL client, and Apollo or urql handed a body they do not
        // recognise reports "unexpected response" — hiding the one message a
        // pinned consumer actually needs to read.
        //
        // Status 200, unlike REST's 410/404 for the same conditions. A
        // GraphQL client surfaces `errors` from a 200 as readable GraphQL
        // errors but a 4xx as an opaque network error, which would defeat the
        // point of choosing this shape. The divergence is deliberate and
        // recorded in the 2e design's residuals.
        return c.json({
          errors: [
            {
              message:
                kind === 'retired'
                  ? `Version ${segment} is no longer served. Live versions: ${live}.`
                  : `Version ${segment} does not exist. Live versions: ${live}.`,
              extensions: {
                code: kind === 'retired' ? 'VERSION_RETIRED' : 'VERSION_UNKNOWN',
                current: model.current,
                live: model.live,
              },
            },
          ],
        })
      })
    }
  }

  // ── Admin routes — all registered AFTER the blanket use() so auth middleware
  //    runs before every handler. registerConfigRoute is called first so its
  //    GET <admin root>/config handler wins over the stale stub in content.ts.
  registerConfigRoute(
    app,
    {
      name: cmsName,
      ...(maxFileSize !== undefined && { maxFileSize }),
      // Cloud storage (s3/cloudinary) issues real presigned URLs, so the admin
      // uploads straight to it — never routing the file through the server
      // (which breaks on serverless). Local storage has no presigned receiver,
      // so it uses the direct upload endpoint.
      presignedUploads: storage.type !== 'local',
    },
    rolesRegistry,
    db,
    adminPaths,
  )
  registerSchemaRoute(app, registry, db, adminPaths)
  registerUserRoutes(app, db, requirePermission, requireHierarchy, adminPaths)

  registerAdminContentRoutes(app, registry, repos, projectors, requirePermission, db, adminPaths)
  registerAdminMediaRoutes(app, mediaRepo, storage, requirePermission, maxFileSize, adminPaths)

  return { prefix, app }
}
