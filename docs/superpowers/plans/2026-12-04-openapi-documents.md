# OpenAPI Documents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve real OpenAPI documents at `{prefix}/openapi.json` and a role-filtered `/admin/api/openapi.json`, built lazily at runtime from the registry and the app's own registered routes, and remove the `routes.ts` codegen.

**Architecture:** A new `packages/api/src/openapi/` module turns the registry into Zod schemas (one per response shape, §6 of the spec) and assembles two documents with `@hono/zod-openapi`'s generator. Public paths come from `paths.ts`; admin paths from a new `createAdminPaths()` that the admin registrars also use. Each admin route's gate permission is read from the registered Hono routes themselves (`app.routes`), via a tag `requirePermission` puts on the middleware it returns, so the permission is written once, at registration. `app.ts` loads the module with a dynamic `import()` on the first docs request and caches one public document and one admin document per role.

**Tech Stack:** TypeScript strict, Hono 4 (`app.routes`), Zod 4, `@hono/zod-openapi` 1.x (`OpenAPIRegistry`, `OpenApiGeneratorV3`, `extendZodWithOpenApi` as needed), Vitest, Postgres test DB.

**Spec:** [docs/v2/openapi-docs.md](../../v2/openapi-docs.md). Read it first; section numbers below (§N) refer to it.

## Global Constraints

- No new dependency in any package. `@hono/zod-openapi` and `zod` are already `api` dependencies.
- Documents declare `openapi: '3.0.3'` and `info.version: '1.0.0'`; `info.title` is `` `${name} Public API` `` / `` `${name} Admin API` `` where `name` is `CreateCmsAppOptions.name ?? 'Manguito CMS'`.
- The public document lists only unversioned paths (ADR api/0012). No `/{prefix}/v1/...` path, no `/graphql`.
- The admin document never lists `/admin/api/auth/*`, `/admin/api/config`, `/admin/api/schema`, or `/admin/api/openapi.json`.
- Removed fields (`field.removed === true`) appear in no schema and no request body.
- No handler's behavior changes: same paths, statuses, codes, messages, and parsing. The only edits to existing route files are swapping inline path strings for builder calls (Task 2) and swapping duplicate pagination code for the shared parser (Task 1).
- Nothing under `packages/api/src/openapi/` is imported statically by `app.ts` or `index.ts` (spec §7, lazy import). `app.ts` may `import type` from it.
- Layer boundaries (CLAUDE.md): api imports only core and db. Result types, not throws, for expected failures; the builders here have none (bad input is a programmer error and may throw).
- Each task's gate list: `pnpm --filter @bobbykim/manguito-cms-api test <files>`, then `pnpm lint`, `pnpm typecheck`; Task 8 adds `pnpm build:packages`, `pnpm test`, `pnpm smoke`. Tests need `pnpm db:test:up` and `.env.test`.
- Every test below names the mutation it rejects (PLAN-QUALITY rule 1). Each task has a step that applies that mutation and watches the test go red, then reverts it.

## Review Focus

Inputs the spec implies that no test would otherwise exercise, most likely to bite first. Each has a test in its owning task.

1. **An app built with `versions`** (live `['v1']`): the public document must not list `/api/v1/...` paths, and the parity test must not count them as undocumented. Pinned in Task 6.
2. **GraphQL enabled:** `/graphql` is registered with `app.all` (method `ALL`); parity must ignore it and the document must not list it. Pinned in Task 6.
3. **A role with no permissions at all:** its admin document still lists the no-gate routes (`change-password`, the `/admin/api/content` and `/admin/api/taxonomy` indexes) and nothing else. Pinned in Task 7.
4. **A programmatic field with `on_list: false`:** absent from list responses, present on items. The public schemas must make programmatic fields optional so both validate. Pinned in Task 5.
5. **A prefix with a trailing slash** (`prefix: '/cms/'`): `normalizePrefix` makes it `/cms`; the document must use the normalized prefix, never `//`. Pinned in Task 6.

---

## File Structure

| File | Responsibility |
|---|---|
| `packages/api/src/routes/query-params.ts` (modify) | `PAGINATION` constants; `parsePagination` reads them |
| `packages/api/src/routes/media.ts`, `routes/admin/media.ts` (modify) | use the shared `parsePagination`; export `VALID_MEDIA_TYPES` |
| `packages/api/src/paths.ts` (modify) | `AdminPaths` type and `createAdminPaths()` |
| `packages/api/src/routes/admin/{content,media,users,schema}.ts` (modify) | register with `createAdminPaths()` |
| `packages/api/src/middleware/permission.ts`, `middleware/hierarchy.ts` (modify) | tag returned middleware; `gateOf()` / `isHierarchyCheck()` readers |
| `packages/api/src/openapi/field-schemas.ts` (create) | Zod schemas per type and response shape; request bodies; envelopes |
| `packages/api/src/openapi/route-gates.ts` (create) | `routeGates(routes)`: method+path → gate permission, hierarchy flag |
| `packages/api/src/openapi/public-document.ts` (create) | `buildPublicDocument()` |
| `packages/api/src/openapi/admin-document.ts` (create) | `buildAdminDocument()` |
| `packages/api/src/openapi/handler.ts` (create) | the lazily imported entry: `createOpenApiDocuments()` with caches |
| `packages/api/src/app.ts` (modify) | replace the two stub routes with lazy, cached handlers |
| `packages/api/src/codegen/` (delete), `packages/cli/src/codegen/routes.ts` (delete) | removals, Task 8 |

Tests live beside their code in `__tests__/` folders, as the package does today.

---

### Task 1: Shared pagination limits

**Files:**
- Modify: `packages/api/src/routes/query-params.ts` (`parsePagination`)
- Modify: `packages/api/src/routes/media.ts` (delete its local `parsePagination`; export `VALID_MEDIA_TYPES`)
- Modify: `packages/api/src/routes/admin/media.ts` (the `GET /admin/api/media` handler's inline page/per_page check)
- Test: `packages/api/src/routes/__tests__/query-params.pagination.test.ts` (create)

**Interfaces:**
- Produces: `export const PAGINATION = { DEFAULT_PAGE: 1, DEFAULT_PER_PAGE: 10, MAX_PER_PAGE: 100 } as const` in `routes/query-params.ts`; `export const VALID_MEDIA_TYPES: ReadonlySet<'image' | 'video' | 'file'>` in `routes/media.ts`. `parsePagination`'s signature is unchanged.

The admin media handler's inline check has the same defaults (1, 10) and limits (1–100) as `parsePagination` today; replace it with a `parsePagination` call and keep its error response byte-for-byte. The GraphQL resolver's own `perPage > 100` check (`graphql/resolvers.ts`) is out of scope.

- [ ] **Step 1: Write the failing test** `query-params.pagination.test.ts`

```ts
it('parsePagination enforces PAGINATION.MAX_PER_PAGE', () => {
  expect(parsePagination('1', String(PAGINATION.MAX_PER_PAGE))).toEqual({ ok: true, page: 1, per_page: PAGINATION.MAX_PER_PAGE })
  expect(parsePagination('1', String(PAGINATION.MAX_PER_PAGE + 1))).toEqual({ ok: false })
  expect(parsePagination(undefined, undefined)).toEqual({ ok: true, page: PAGINATION.DEFAULT_PAGE, per_page: PAGINATION.DEFAULT_PER_PAGE })
})
it('every REST list route refuses per_page above PAGINATION.MAX_PER_PAGE', async () => {
  // public media list and admin media list, through createCmsApp + authenticatedRequest(app, 'admin', ...)
  // expect each: status 400, error.code 'INVALID_PAGINATION' at MAX+1, and 200 at MAX
})
```
The second test seeds role users with `seedRoleUsers(await getTestDb())` from `@bobbykim/manguito-cms-test-utils` and builds the app with `createTestApp(testParsedSchema, db)` from `packages/api/src/__tests__/test-app.ts`.

Mutation it rejects: change `PAGINATION.MAX_PER_PAGE` to 50 while either media handler keeps its own literal 100 → the "200 at MAX" or "400 at MAX+1" assertion fails for that route.

- [ ] **Step 2: Run it; expect FAIL** (`PAGINATION` is not exported). `pnpm --filter @bobbykim/manguito-cms-api test src/routes/__tests__/query-params.pagination.test.ts`
- [ ] **Step 3: Add `PAGINATION`, make `parsePagination` read it, point both media handlers at it.**
- [ ] **Step 4: Run it; expect PASS.** Then apply the mutation (edit only `routes/media.ts` back to a local literal `50`), see red, revert.
- [ ] **Step 5: Gates.** The test command above for `src/routes` and `src/__tests__/admin.integration.test.ts` / `public.integration.test.ts`, then `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 6: Commit** `refactor(api): share the REST pagination limits`

---

### Task 2: Admin path builder

**Files:**
- Modify: `packages/api/src/paths.ts`
- Modify: `packages/api/src/routes/admin/content.ts`, `routes/admin/media.ts`, `routes/admin/users.ts`, `routes/admin/schema.ts` (path strings only)
- Test: `packages/api/src/__tests__/paths.test.ts` (extend)

**Interfaces:**
- Produces, in `paths.ts`:

```ts
export type AdminPaths = {
  contentIndex(): string                         // /admin/api/content
  taxonomyIndex(): string                        // /admin/api/taxonomy
  contentCollection(typeName: string): string    // /admin/api/content/{typeName}
  contentItem(typeName: string): string          // /admin/api/content/{typeName}/:id
  taxonomyCollection(typeName: string): string   // /admin/api/taxonomy/{typeName}
  taxonomyItem(typeName: string): string         // /admin/api/taxonomy/{typeName}/:id
  mediaCollection(): string                      // /admin/api/media
  mediaItem(): string                            // /admin/api/media/:id
  mediaUpload(kind: 'image' | 'video' | 'file'): string  // /admin/api/media/{kind}
  mediaPresignedUrl(): string                    // /admin/api/media/presigned-url
  mediaConfirm(): string                         // /admin/api/media/confirm/:id
  users(): string                                // /admin/api/users
  userItem(): string                             // /admin/api/users/:id
  userResetPassword(): string                    // /admin/api/users/:id/reset-password
  changePassword(): string                       // /admin/api/users/change-password
}
export function createAdminPaths(): AdminPaths
```

Each value is exactly the string the registrar uses today. Find them with `grep -nE "app\.(get|post|put|patch|delete)\(" -A1 packages/api/src/routes/admin/*.ts`. Admin content's `basePath` is `` `content/${typeName}` `` (in `registerAdminContentRoutes`), so its collection is `/admin/api/content/{typeName}`. Auth, config and schema keep their literals: they are excluded from the document and need no builder. The stale `GET /admin/api/config` stub at the bottom of `routes/admin/content.ts` stays as it is.

- [ ] **Step 1: Write the failing test** in `paths.test.ts`: `createAdminPaths()` returns each string above for `typeName = 'content--post'` / `'taxonomy--tag'` and `kind = 'video'`, one `expect(...).toBe(...)` per method. Mutation it rejects: `contentCollection` returning `/admin/api/${typeName}`. That was the generated file's bug, so the test makes it fail loudly.
- [ ] **Step 2: Run; expect FAIL** (no export).
- [ ] **Step 3: Implement `createAdminPaths()`; replace every matching inline path in the four registrars with the builder call.** `registerAdminContentRoutes`, `registerAdminMediaRoutes`, `registerUserRoutes` and `registerSchemaRoute` each call `createAdminPaths()` themselves; their signatures don't change.
- [ ] **Step 4: Run** `paths.test.ts`, `admin.integration.test.ts`, and every file under `src/routes/__tests__/` whose name contains `admin` or `users` or `media`. Expect PASS. Apply the mutation, see `paths.test.ts` red **and** an admin integration test red (the registrar now serves the wrong path), revert.
- [ ] **Step 5: Gates:** `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 6: Commit** `refactor(api): build admin route paths in one place`

---

### Task 3: Readable gates on registered routes

**Files:**
- Modify: `packages/api/src/middleware/permission.ts` (`createPermissionMiddleware`)
- Modify: `packages/api/src/middleware/hierarchy.ts` (`createHierarchyMiddleware`)
- Create: `packages/api/src/openapi/route-gates.ts`
- Test: `packages/api/src/openapi/__tests__/route-gates.test.ts`

**Interfaces:**
- Produces, in `middleware/permission.ts`: `export function gateOf(handler: unknown): Permission | undefined`. It returns the permission that `requirePermission(permission)` was called with, for a middleware it returned, and otherwise `undefined`. Store it under a module-private `Symbol` on the returned function.
- Produces, in `middleware/hierarchy.ts`: `export function isHierarchyCheck(handler: unknown): boolean`, true for a middleware `requireHierarchy()` returned. Same mechanism.
- Produces, in `openapi/route-gates.ts`:

```ts
export type RouteGate = { permission: Permission | null; hierarchy: boolean }
export function routeKey(method: string, path: string): string   // `${METHOD} ${path}`, method upper-cased
export function routeGates(routes: readonly RouterRoute[]): Map<string, RouteGate>
```
`routeGates` groups `app.routes` entries by method and path. It skips method `ALL` (the `app.use` and `app.all` entries). For each route it finds the tagged handlers: `permission` is the one `gateOf` value, and `hierarchy` is whether any `isHierarchyCheck` is true. Two different permissions on one route is a programmer error: throw.

Import it with `import type { RouterRoute } from 'hono/types'`. `hono/types` is in hono's `exports`.

- [ ] **Step 1: Write the failing tests** in `route-gates.test.ts`. They build a bare `new Hono()` with a `createPermissionMiddleware(rolesRegistry)` and a `createHierarchyMiddleware(...)` (stub `getUserRole`):

```ts
it('reads each route's gate permission from its registration', () => {
  app.get('/a', requirePermission('users:read'), h)
  app.post('/a', requirePermission('users:create'), h)
  app.get('/open', h)
  const gates = routeGates(app.routes)
  expect(gates.get('GET /a')).toEqual({ permission: 'users:read', hierarchy: false })
  expect(gates.get('POST /a')).toEqual({ permission: 'users:create', hierarchy: false })
  expect(gates.get('GET /open')).toEqual({ permission: null, hierarchy: false })
})
it('flags hierarchy checks and ignores app.use / app.all entries', () => {
  app.use('/admin/*', mw); app.all('/graphql', h)
  app.patch('/u/:id', requirePermission('users:edit'), requireHierarchy(), h)
  const gates = routeGates(app.routes)
  expect(gates.get('PATCH /u/:id')).toEqual({ permission: 'users:edit', hierarchy: true })
  expect([...gates.keys()].some((k) => k.startsWith('ALL '))).toBe(false)
})
```
Mutations they reject: `gateOf` returning a constant, which fails the `users:create` row; `routeGates` keeping `ALL` entries, which fails the second test.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement the tags, `gateOf`, `isHierarchyCheck`, `routeKey`, `routeGates`.** The middleware's runtime behavior must not change.
- [ ] **Step 4: Run; expect PASS.** Apply each mutation, see red, revert. Also run `src/middleware/__tests__` to confirm the permission and hierarchy middleware tests still pass.
- [ ] **Step 5: Gates:** `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 6: Commit** `feat(api): make route gates readable from registered routes`

---

### Task 4: Field schemas per response shape

**Files:**
- Create: `packages/api/src/openapi/field-schemas.ts`
- Test: `packages/api/src/openapi/__tests__/field-schemas.test.ts`. Port the assertions of `packages/api/src/codegen/__tests__/routes.cardinality.test.ts` here; that file itself is deleted in Task 8.

**Interfaces:**
- Consumes: `relationCardinality`, `ParsedField`, `SchemaRegistry` from `@bobbykim/manguito-cms-core`; `VALID_MEDIA_TYPES` (Task 1).
- Produces:

```ts
export type ResponseShape = 'public-list' | 'public-item' | 'admin-list' | 'admin-item'
type DocType = ParsedContentType | ParsedTaxonomyType
export function typeResponseSchema(type: DocType, registry: SchemaRegistry, shape: ResponseShape): z.ZodObject
export function writeBodySchema(type: DocType, registry: SchemaRegistry, op: 'create' | 'update'): z.ZodObject
export function mediaItemSchema(): z.ZodObject
export function itemEnvelope(data: z.ZodType): z.ZodObject     // { ok: true, data }
export function listEnvelope(data: z.ZodType): z.ZodObject     // { ok: true, data: data[], meta }
export function errorEnvelope(codes: readonly [string, ...string[]]): z.ZodObject  // { ok: false, error: { code: enum(codes), message, details? } }
export function okEnvelope(): z.ZodObject                      // { ok: true } (deletes, change-password)
```

Rules (spec §6). These are the only decisions here; the rest is the existing `fieldToZodSchema` mapping returning Zod values instead of strings:

- Response objects are `.strict()`, so an undocumented key fails validation in Task 5.
- Skip `removed === true` fields everywhere.
- Scalars, enums, and nullability/optionality follow `fieldToZodSchema`, `fieldEntrySchema`, `acceptsNull` and `relationCardinality` exactly as they are in `codegen/routes.ts` today. Copy them, then let Task 5 correct any shape the real API disagrees with.
- System fields as in `systemFieldEntries` (`slug` only on non-singleton content).
- Relation fields by shape, from the spec §6 table:
  - **public-\*:** media → `mediaItemSchema()` (nullable when the field is). Paragraph/reference → `id | object` union: the id (array of ids for `'many'`), or the paragraph schema / related type's `public-item` schema. Recursion through a self-referencing type (the fixture's tag → `related_tags`) must terminate: expand one level, ids below.
  - **admin-item:** media → uuid. Paragraph → the paragraph's admin row object (array for `'many'`). Reference → uuid, or uuid array for `'many'`.
  - **admin-list:** media → uuid. Paragraph and many-to-many reference fields are absent. A one-to-one reference is a uuid.
- Programmatic fields: in `public-*` shapes, `z.unknown().optional()`. Absent in `admin-*`.
- `writeBodySchema('create')` = writable fields (no programmatic, no system fields) + `published: z.boolean().optional()` + `slug: z.string()` for collection content only. `'update'` = the same, all `.optional()`. Request bodies are not `.strict()`.
- Import `z` from `@hono/zod-openapi`, not `zod`, so `.openapi()` is available. Name the paragraph and type schemas as components (`.openapi('<PascalName><Shape>')`), so the documents reference them instead of inlining them.

- [ ] **Step 1: Write the failing tests.** Use `makeCardinalityFixture('oafs')` from `packages/api/src/__tests__/relation-cardinality.fixture.ts`:
  - **The ported cardinality cases:** `tags` is an id array, `category` a single id, `link` not an array and `cards` an array, under `admin-item`. Mutations: the old one-to-many rule; wrapping every paragraph in an array.
  - **The ported #56 nullability cases** (`link` nullable+optional, list relations never nullable, an optional boolean never null), checked with `safeParse` on concrete values rather than on string output. Mutation: drop `.nullable()` for an optional "one" relation.
  - `typeResponseSchema(post, r, 'admin-list').shape` has no `cards` and no `tags` key. Mutation: build admin-list like admin-item.
  - `typeResponseSchema(post, r, 'public-item')` accepts both `{ ...base, tags: [uuid] }` and `{ ...base, tags: [tagObject] }`. Mutation: ids only.
  - **A tombstoned field:** parse a variant schema with `removed: true` on `rating` through `parseOrThrow`. If the parser refuses `removed` without a version model, build the registry the way `packages/api/src/__tests__` tombstone tests do; find them with `grep -rln "removed: true" packages/api/src --include=*.test.ts`. Expect `rating` absent from every shape and both bodies. Mutation: drop the `removed` filter.
  - `writeBodySchema(post, r, 'create')` requires `slug`, and the singleton fixture's (`parseOrThrow` with `only_one: true`, as in `routes.labels.test.ts`'s `singletonRegistry`) has no `slug` key. Mutation: always add `slug`.
  - **Review Focus 4:** a type with a programmatic field. `public-list` accepts a row without it and a row with it, and `admin-item` rejects a row with it (strict). Mutation: programmatic required in public shapes.
- [ ] **Step 2: Run; expect FAIL** (module missing).
- [ ] **Step 3: Implement `field-schemas.ts`.**
- [ ] **Step 4: Run; expect PASS.** Apply each named mutation, see red, revert.
- [ ] **Step 5: Gates:** `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 6: Commit** `feat(api): build OpenAPI field schemas per response shape`

---

### Task 5: Response shapes match real responses

This task pins the spec §6 table against the running API. Where a response disagrees with Task 4's schema, fix the **schema**, never the handler (Global Constraints), and note the corrected cell in the commit message.

**Files:**
- Create: `packages/api/src/openapi/__tests__/openapi.fixture.ts`
- Create: `packages/api/src/openapi/__tests__/response-shapes.integration.test.ts`
- Modify: `packages/api/src/openapi/field-schemas.ts` (only where a test proves a cell wrong)

**Interfaces:**
- Produces: `makeOpenApiFixture(prefix: string)`, returning `{ registry, resolvers, basePath, names, tables }`, plus `createOpenApiTables(db, fx)`, `dropOpenApiTables(db, fx)` and `seedOpenApiRows(db, fx)`, which returns the seeded ids. The fixture is built through `parseOrThrow` and `buildSchemaRegistry`, never hand-built (PLAN-QUALITY rule 4). Its tables use `tableSql` from `relation-cardinality.fixture.ts`, which already handles junctions the way `createFixtureTables` does.

The fixture's content type has every relation kind:
- an `image` field;
- a one-to-one paragraph and a one-to-many paragraph;
- a one-to-one reference and a many-to-many reference to a taxonomy;
- a programmatic field `reading_time` with `on_list: true`;
- a programmatic field `item_only` with `on_list: false`;
- a singleton content type.

Resolvers are written the way `graphql.integration.test.ts` writes its `resolvers` map (`schema`, `field`, `on_list`, `resolve`, `__manguito_programmatic: true`). Seeded rows fill every field, are published, and include one `media` row. Insert that row with the `createMediaRepository(db).create(...)` call used by existing media tests; find one with `grep -rn "mediaRepo.create\|createMediaRepository(db)" packages/api/src/__tests__`.

- [ ] **Step 1: Write the test.** For each call, `expect(res.status).toBe(200)` and then `expect(schema.safeParse(body).error).toBeUndefined()`, where `schema` is the envelope of Task 4's schema for that route:
  - `GET {prefix}/{basePath}` → `listEnvelope(typeResponseSchema(post, r, 'public-list'))`, with no `include` and with `include=` every relation field;
  - `GET {prefix}/{basePath}/{slug}`, with and without `include`, → `public-item`;
  - `GET {prefix}/{singletonBase}` → `public-item` of the singleton;
  - `GET {prefix}/taxonomy/{tag}` and `/{id}` → the taxonomy's public shapes;
  - `GET {prefix}/media` and `/{id}` → `mediaItemSchema()` envelopes;
  - admin, via `authenticatedRequest(app, 'admin', ...)`:
    - `GET /admin/api/content/{post}` → `admin-list`;
    - `GET .../{id}` → `admin-item`;
    - `POST` (a new slug) and `PATCH` → `admin-item`.

  Also assert `item_only` is absent from the public list rows and present on the public item. That pins Review Focus 4 against reality.

  Mutation it rejects: in Task 4, make `admin-list` include paragraph fields as required. The admin list call then fails `safeParse`. And any strict-schema key that the API doesn't return fails too.
- [ ] **Step 2: Run.** Expect failures wherever the spec's table or the copied codegen rules are wrong. Each failure message names the path and key.
- [ ] **Step 3: Correct `field-schemas.ts` until every call validates.** Add a Task 4 unit case for each corrected cell, so the rule is pinned without a DB.
- [ ] **Step 4: Run both test files; expect PASS.** Apply the named mutation, see red, revert.
- [ ] **Step 5: Gates:** `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 6: Commit** `test(api): pin documented response shapes to real responses`

---

### Task 6: Public document

**Files:**
- Create: `packages/api/src/openapi/public-document.ts`
- Test: `packages/api/src/openapi/__tests__/public-document.test.ts` (unit) and `packages/api/src/openapi/__tests__/document-parity.integration.test.ts` (public half)

**Interfaces:**
- Consumes: Task 4's schemas; `createPublicPaths`, `createVersionedPaths`, `normalizePrefix` from `paths.ts`; `PAGINATION`, `SORTABLE_FIELDS` from `routes/query-params.ts`; `VALID_MEDIA_TYPES` (Task 1).
- Produces:

```ts
export type OpenApiDocument = ReturnType<OpenApiGeneratorV3['generateDocument']>
export type DocumentInput = { registry: SchemaRegistry; prefix: string /* normalized */; name: string; rateLimited: boolean }
export function buildPublicDocument(input: DocumentInput): OpenApiDocument
export function toOpenApiPath(honoPath: string): string   // ':id' → '{id}'
```

Routes and parameters come from spec §4, route by route. The index routes `GET {prefix}/content` and `/taxonomy` return `{ ok, data: { name, label, only_one }[] }` and `{ name, label }[]` respectively (their handlers are `registerListRoute(paths.collection('content'), ...)` and the taxonomy one in `routes/content.ts`).

Error responses per route are the codes its handler returns. Find them with `grep -nE "code: '" packages/api/src/routes/content.ts packages/api/src/routes/media.ts`. Content lists, for example, return 400 `INVALID_PAGINATION`, `INVALID_SORT_FIELD`, `INVALID_FILTER_FIELD` and `INVALID_INCLUDE_FIELD`. Add 429 `RATE_LIMITED` to every list route when `rateLimited` is true.

- [ ] **Step 1: Write the failing unit tests** (`makeOpenApiFixture('oapd')`, `prefix: '/api'`):
  - `Object.keys(doc.paths)` equals, as a sorted set, the expected list: the two indexes, collection and item for the post, the singleton, collection and item for the tag, and the media pair, all in `{param}` form. Mutation: take paths from core's `api.collection_path`, which was the old bug.
  - `doc.paths['/api/taxonomy/{tag}'].get.parameters` names only `page` and `per_page`. Mutation: give every list the content list's parameters.
  - Every public path has a `get` operation and no other. Mutation: copy an admin write route into the public document.
  - The content list's 400 response `code` enum contains `INVALID_PAGINATION` and `INVALID_INCLUDE_FIELD`. With `rateLimited: true` it has a 429. With `rateLimited: false` it has none. Mutation: always add 429.
  - `per_page`'s schema has `maximum: PAGINATION.MAX_PER_PAGE`.
  - **Review Focus 5:** `buildPublicDocument({ ..., prefix: normalizePrefix('/cms/') })` has every path starting `/cms/` and none containing `//`.
- [ ] **Step 2: Write the failing parity test** (`document-parity.integration.test.ts`, test DB). Build `createCmsApp` with the fixture, then compare:
  - **routes:** `app.routes`, filtered to method `GET`, paths under the prefix, not under `{prefix}/v`+digit, and not `{prefix}/openapi.json`, then deduplicated;
  - **documented:** each `doc.paths` key in `:param` form.

  The two sets must be equal.
  - **Review Focus 1:** repeat with `versions: { current: 'v1', live: ['v1'], projections: {} }`. The document is identical to the unversioned one, and the filter removes every `/api/v1/` route.
  - **Review Focus 2:** repeat with `graphql: { enabled: true, ... }`, building the resolved config the way `graphql.integration.test.ts` does. No `/graphql` key appears in the document.
  - **Spec §8 test 7:** repeat with `prefix: '/v2api'`. The sets still match, and every documented path starts `/v2api/`.

  Mutation it rejects: drop the singleton loop from `buildPublicDocument`, which leaves a registered route undocumented.
- [ ] **Step 3: Run both; expect FAIL.**
- [ ] **Step 4: Implement `buildPublicDocument`** with an `OpenAPIRegistry`, one `registerPath` per route, then `new OpenApiGeneratorV3(registry.definitions).generateDocument({ openapi: '3.0.3', info: { title, version: '1.0.0' } })`.
- [ ] **Step 5: Run; expect PASS.** Apply each mutation, see red, revert.
- [ ] **Step 6: Gates:** `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 7: Commit** `feat(api): build the public OpenAPI document from the app's paths`

---

### Task 7: Admin document, filtered by role

**Files:**
- Create: `packages/api/src/openapi/admin-document.ts`
- Test: `packages/api/src/openapi/__tests__/admin-document.test.ts` (unit); extend `document-parity.integration.test.ts` (admin half)

**Interfaces:**
- Consumes: Tasks 2–4 and 6 (`createAdminPaths`, `routeGates`, `routeKey`, field schemas, `DocumentInput`, `OpenApiDocument`, `toOpenApiPath`).
- Produces:

```ts
export const ADMIN_EXCLUDED: readonly string[]   // route keys: every POST /admin/api/auth/*, GET /admin/api/config, GET /admin/api/schema, GET /admin/api/openapi.json
export function buildAdminDocument(input: DocumentInput & { routes: readonly RouterRoute[] }, role: ParsedRole): OpenApiDocument
```

How it works:
- It walks the routes spec §5 lists, building each path with `createAdminPaths()`.
- It looks up each route's gate with `routeGates(input.routes).get(routeKey(method, path))`.
- **A route with no gate entry is a programmer error, so throw.** That makes a documented route the app doesn't register fail loudly.
- It keeps a route when the gate's `permission` is `null` or is in `role.permissions`.

What each route documents:
- **403 `INSUFFICIENT_PERMISSION`** on every gated route.
- **Extra 403 text** for the conditions in spec §5:
  - "publishing (`published: true`) also requires `content:edit`" on content and taxonomy `POST`, `PATCH` and the singleton `PUT`;
  - "the first save also requires `content:create`" on the singleton `PUT`;
  - "a target user whose role outranks yours is refused (`INSUFFICIENT_PRIVILEGE`)" when `gate.hierarchy` is true.
- **401** `UNAUTHORIZED`, `TOKEN_EXPIRED` and `TOKEN_INVALID` on every route.
- **403 `PASSWORD_CHANGE_REQUIRED`** on every route except `change-password`.
- **`components.securitySchemes.cookieAuth`** = `{ type: 'apiKey', in: 'cookie', name: 'auth_token' }`, with `security: [{ cookieAuth: [] }]` at the document level.

Bodies are `writeBodySchema`. Responses are the `admin-item` / `admin-list` envelopes. The other codes per route come from `grep -nE "code: '" packages/api/src/routes/admin/{content,media,users}.ts`. They include `SLUG_CONFLICT` and `INVALID_SLUG_FORMAT` on collection `POST`/`PATCH`, `ITEM_IN_USE` on content and taxonomy `DELETE` (singletons included), and `SINGLETON_ALREADY_EXISTS` on a singleton `POST`.

Media and user schemas are written from their handlers: `UserRow` and the `SELECT` columns in `routes/admin/users.ts`, `MediaItem` from core for media. The admin media list's query parameters are `page`, `per_page`, `type`, `mime_type`, `filename` and `orphaned` (`grep -n "c.req.query" packages/api/src/routes/admin/media.ts`). Admin content lists take `page`, `per_page`, sorting, `filter[...]` and `published`, but not `include` (spec §5).

- [ ] **Step 1: Write the failing unit tests.** Use `routes` from a `createCmsApp(...)` built on the fixture with `db` from `getTestDb()`. Registration runs no query, and the real app is the only honest `routes` source.
  - **The admin role** (`testParsedSchema.roles.roles` entry `'admin'`): every route spec §5 lists is present. Spot-check the singleton `PUT` and `DELETE`, `POST .../users/{id}/reset-password` and `POST .../media/confirm/{id}`. Mutation: forget the singleton `PUT`, the bug #68 named.
  - **The viewer role:** no `/admin/api/users` path at all, and no `post`/`patch`/`delete` under content. `change-password` and the two index routes are present. Mutation: ignore `role.permissions`.
  - **A custom role** `{ name: 'drafter', permissions: ['content:read', 'content:create'], ... }`, passed straight to `buildAdminDocument`, since it needs no DB user: content `POST` is present, and its 403 description mentions `content:edit`. Content `PATCH` is absent. Mutation: drop the publishing note.
  - **Review Focus 3:** a role with `permissions: []` gets exactly the no-gate routes.
  - **Error codes:** the collection `POST`'s 409 `code` enum contains `SLUG_CONFLICT`, the singleton `DELETE`'s 409 contains `ITEM_IN_USE`, and the singleton `POST`'s 409 contains `SINGLETON_ALREADY_EXISTS`. Mutation: drop `SLUG_CONFLICT`.
  - **Exclusions:** no path starts `/admin/api/auth`, and none is `/admin/api/config`, `/admin/api/schema` or `/admin/api/openapi.json`.
  - **The admin content list's parameters** contain no `include`. Mutation: reuse the public list parameters.
- [ ] **Step 2: Write the failing admin parity test.** Collect every non-`ALL` route under `/admin/api/` in `app.routes`, deduplicated. Each one must be either in the admin role's document, with `routeGates` agreeing with the documented gate, or in `ADMIN_EXCLUDED`. Then check that the recorded gates are enforced. For each permission the viewer lacks (`users:read`, `content:delete`, `media:delete`), pick one route the admin document gates on it, send `authenticatedRequest(app, 'viewer', method, path)`, and expect 403 `INSUFFICIENT_PERMISSION`. Mutation: register a new admin route in the test app with no documentation (`app.get('/admin/api/extra', ...)` after `createCmsApp`); parity fails, then the test removes it.
- [ ] **Step 3: Run; expect FAIL.**
- [ ] **Step 4: Implement `buildAdminDocument`.**
- [ ] **Step 5: Run; expect PASS.** Apply each mutation, see red, revert.
- [ ] **Step 6: Gates:** `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 7: Commit** `feat(api): build the role-filtered admin OpenAPI document`

---

### Task 8: Serve lazily, cache, and remove the codegen

**Files:**
- Create: `packages/api/src/openapi/handler.ts`
- Modify: `packages/api/src/app.ts`. Replace the hand-built `app.get(publicPaths.openapi(), ...)` stub and the `'/admin/api/openapi.json'` stub. Keep the admin route where it is, after the blanket `/admin/api/*` auth `use()`.
- Test: `packages/api/src/openapi/__tests__/serving.integration.test.ts`; update `public.integration.test.ts` and `admin.integration.test.ts`, whose OpenAPI tests stay and must still pass.
- Delete: `packages/api/src/codegen/` (with its `__tests__`); the `./codegen` entry in `packages/api/package.json` `exports` and `'src/codegen/index.ts'` in `packages/api/tsup.config.ts`; `packages/cli/src/codegen/routes.ts`, plus its import and calls in `packages/cli/src/commands/build.ts` and `dev.ts` (startup and `onSchemaFileChange`), plus the `generateRoutes` mocks and assertions in `packages/cli/tests/build.test.ts` and `dev.test.ts`.
- Create: `.changeset/runtime-openapi-documents.md`. **api minor:** it says the `./codegen` export is removed and the served documents replace it. **cli patch:** it says `routes.ts` is no longer generated, and that existing `.manguito/routes.ts` and `dist/generated/routes.ts` files can be deleted.

**Interfaces:**
- Produces, in `openapi/handler.ts`:

```ts
export type OpenApiDocuments = {
  publicDocument(): OpenApiDocument
  adminDocument(role: ParsedRole): OpenApiDocument
}
export function createOpenApiDocuments(input: DocumentInput & { routes: readonly RouterRoute[] }): OpenApiDocuments
```
It builds each document on first call, then caches one public document and one per `role.name`.

- In `app.ts`: a `let docs: Promise<OpenApiDocuments> | undefined` in `createCmsApp`'s closure, created by the first docs request:

  ```ts
  docs ??= import('./openapi/handler.js').then((m) => m.createOpenApiDocuments({ registry, prefix, name: cmsName, rateLimited: listRateLimit !== undefined, routes: app.routes }))
  ```

  Reading `app.routes` at that moment sees every registered route. The admin handler takes `rolesRegistry[c.get('user').role]`, the same lookup `createPermissionMiddleware` uses. An unknown role answers 403 `INSUFFICIENT_PERMISSION`, matching that middleware.

- [ ] **Step 1: Write the failing serving tests** (`serving.integration.test.ts`):
  - **Lazy:** `vi.mock('../handler', ...)`, with a factory that increments a counter and re-exports the real module (`await vi.importActual`). After `createCmsApp(...)` and a `GET` of a public content route, the counter is 0. After `GET /api/openapi.json` it's 1, and after a second docs request it's still 1. Mutation: a static `import` of `./openapi/handler.js` in `app.ts`.
  - **Cached:** two `GET /api/openapi.json` bodies are deep-equal. Count builds by also mocking `../public-document` and `../admin-document` with factories that wrap the real `buildPublicDocument` / `buildAdminDocument` (via `vi.importActual`) in `vi.fn`. Expect one public build. Two `authenticatedRequest(app, 'admin', 'GET', '/admin/api/openapi.json')` calls make one admin build. A viewer request then makes a second. Mutation: no cache.
  - **Hot swap** (spec §7, dev reload): two apps from `createCmsApp` with different registries (the fixture, and the fixture plus one extra content type parsed with `parseOrThrow`) each serve a document listing their own types only. Mutation: a module-level cache instead of a closure one.
  - **Access:** `/api/openapi.json` without a cookie → 200. `/admin/api/openapi.json` without one → 401. With the viewer → 200, with no `/admin/api/users` path.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement `handler.ts` and the `app.ts` wiring.** Delete the stubs. Then run `grep -n "versionedPaths" packages/api/src/app.ts`. If the stub was `versionedPaths`'s only reader (the comment above its declaration says it is "used only to document the OpenAPI spec"), delete that variable and its comment too.
- [ ] **Step 4: Run** the serving tests plus `public.integration.test.ts` and `admin.integration.test.ts`. Expect PASS. Apply each mutation, see red, revert.
- [ ] **Step 5: Remove the codegen** (the Files list above). Then run `grep -rn "manguito-cms-api/codegen\|codegen/routes\|generateRoutes" packages apps --include=*.ts --include=*.json | grep -v node_modules | grep -v /dist/`; expect no output.
- [ ] **Step 6: Measure** the cold build of each document and its cached read, on the fixture and on `apps/sandbox`'s schema. Use a scratch script under the session scratchpad that calls `createOpenApiDocuments` on a registry loaded the way `manguito build` loads it. Record the numbers for the PR body (spec §7). Don't commit the script.
- [ ] **Step 7: Full gates:** `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`.
- [ ] **Step 8: Commit** in two commits: `feat(api): serve OpenAPI documents built on first request` (the api and app changes, serving tests, and changeset), then `refactor(cli)!: stop generating routes.ts`, whose body says the api `./codegen` export is gone.

---

### Task 9: Records

**Files:**
- Create: `docs/adr/api/0013-runtime-openapi-documents.md`. Status accepted. It records:
  - the runtime, lazy, cached build;
  - one admin document per role, filtered by gate permission;
  - gates read from `app.routes`;
  - the removal of `routes.ts` and `./codegen`.

  It supersedes the "Codegen Pipeline" section of the phase 5 OpenAPI decision. Follow the frontmatter and section style of `docs/adr/api/0012-multi-version-public-api.md`.
- Modify: `docs/decisions/phase-05/phase-05-openapi.md`. Add a note at the top of "Codegen Pipeline" pointing to ADR api/0013.
- Modify: `packages/api/CONTEXT.md`. The package description's "serves the OpenAPI spec" gains one sentence on how, plus a glossary entry **Route gate**: the permission a route's `requirePermission` middleware checks, read from the registered routes.
- Modify: `docs/v2/openapi-docs.md`. Set its status to `Implemented`. Where Task 5 corrected a §6 table cell, fix the cell.

- [ ] **Step 1: Write the ADR and the doc edits.**
- [ ] **Step 2:** `pnpm lint:plans docs/superpowers/plans/2026-12-04-openapi-documents.md docs/v2/openapi-docs.md`. The link check covers the edited docs.
- [ ] **Step 3: Commit** `docs: record runtime OpenAPI documents (ADR api/0013)`
- [ ] **Step 4: Draft the three follow-up issues** (spec §10) in the PR body under "Follow-ups to file". Filing them on GitHub is outward-facing, so ask the user before running `gh issue create`.

---

## Self-review notes

- Spec coverage:
  - §2 goals 1–4 → Tasks 2, 4–7, 6–7, 7.
  - §4 → Task 6.
  - §5 → Task 7.
  - §6 → Tasks 4–5.
  - §7 → Task 8.
  - §8:
    - tests 1–2 → Tasks 6–7 parity;
    - test 3 → Task 7;
    - test 4 → Task 5;
    - test 5 → Task 4;
    - test 6 → Task 8;
    - test 7 → Task 6 (Review Focus 5) plus the custom-prefix case;
    - test 8 → Task 8.
  - §9 → Task 8.
  - §10 → Task 9.
