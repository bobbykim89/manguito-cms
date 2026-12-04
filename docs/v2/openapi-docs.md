# OpenAPI Documents — Design

**Date:** 2026-12-04
**Status:** Approved design (pre-implementation)
**Issue:** [#68](https://github.com/bobbykim89/manguito-cms/issues/68)
**Scope:** Serve real OpenAPI documents at `/api/openapi.json` and
`/admin/api/openapi.json`. Build them at runtime from the parsed registry and the
app's own route paths, and stop generating `routes.ts`.

> This is a decision document, not an implementation plan. No code changes with
> it.

---

## 1. Why

Developers fetch `/api/openapi.json` to find the API's routes. Right now
neither document gives them what they need, and the file that was meant to fill
the gap is wrong.

- **The public document is a stub.** `app.ts` builds `/api/openapi.json` by
  hand. It lists the content, taxonomy and media GET paths with a summary and a
  tag. It has no parameters, no request or response shapes, and no error codes,
  and it leaves out the `/api/content` and `/api/taxonomy` index routes.
- **The admin document is empty.** `/admin/api/openapi.json` returns
  `paths: {}`.
- **The generated `routes.ts` has the wrong paths.** `manguito build` and
  `manguito dev` write `.manguito/routes.ts` (and `dist/generated/routes.ts`)
  from `packages/api/src/codegen/routes.ts`. Its paths come from core's
  `api.collection_path` and `api.item_path`. The app never uses those fields: it
  builds its paths in `packages/api/src/paths.ts` and the route registrators.
  When a test schema's generated routes were compared with the routes the app
  registered, no content or taxonomy path matched:

  | Route | Served | Generated |
  |---|---|---|
  | Public content | `/api/{default_base_path}`, `…/:slug` | `/api/{kebab name}` |
  | Public taxonomy | `/api/taxonomy/{type name}` | `/api/taxonomy/{kebab name}` |
  | Admin content | `/admin/api/content/{type name}` | `/admin/api/{kebab name}` |
  | Singleton | `GET /api/{base}`, admin `PUT` upsert | `/api/{base}/{kebab name}`, no `PUT` |

  It also ignores the configured `api.prefix`, and it can't do better:
  `generateRoutes(registry)` never sees the config.
- **Nothing reads `routes.ts`.** No source file imports it. After
  `manguito build`, no compiled server file (`server.js`, `handler.js`,
  `vercel.js` or their chunks) contains anything from it. With `manguito dev`
  running, deleting `.manguito/routes.ts` changed no response.

Issue #68 lists four gaps in the generated schemas: the singleton DELETE,
`SLUG_CONFLICT`, removed fields, and unescaped labels (#95 fixed the labels).
Patching them would polish a file that has the wrong paths and that nobody
reads. This design replaces the file instead.

## 2. Goals

1. **One source of truth for paths.** The documents take every path from the
   same builders the app registers routes with, never from core's
   `api.*_path` fields. Public paths already have builders
   (`createPublicPaths`, `createVersionedPaths`). Admin paths don't: each
   registrar writes them as inline template strings (`admin/content.ts`,
   `admin/media.ts`, `admin/users.ts`). This work adds an admin path builder
   that the registrars and the document both use, with no change to any
   path.
2. **Shapes, not just paths.** Each documented route has its path and query
   parameters, its request body (admin writes), its success response in the
   `{ ok, data }` envelope (with `meta` on lists), and each error status with
   the codes that route can return.
3. **Drift fails CI.** A test compares each document with the routes the app
   registers, so an undocumented route, or a documented one the app doesn't
   serve, fails the build.
4. **The admin document shows each role only what it can call.**

## 3. Non-goals

- **A browsable docs page.** No Swagger UI, Scalar or similar: the documents
  are JSON only. Phase 5 deferred Swagger UI to v2. This design defers it again.
- **Versioned documents.** Per [ADR api/0012](../adr/api/0012-multi-version-public-api.md),
  the document lists only the working schema's unversioned paths, plus media.
  No `/api/v1/...` paths and no document per version.
- **GraphQL.** The GraphQL module has its own introspection.
- **A public or static copy of the admin document.** It is only ever served at
  `/admin/api/openapi.json` to a logged-in user.
- **Moving routes to `OpenAPIHono` / `app.openapi(createRoute(...))`.** Option A
  in the design discussion. It would make the route definitions validate
  requests with Zod, which changes the error codes and messages clients get
  today. The handlers and their validation are untouched here.
- **Fixing core's `api.collection_path` / `api.item_path`.** After this change
  only codegen reads them, and codegen goes away. Whether core drops or corrects
  them is a separate cleanup (see §10).

**Anti-goal:** a document that lies. A documented path the app doesn't serve, a
response shape that isn't what the route returns, or an admin route the viewer's
role is refused, is worse than the stub. Every rule below serves that.

## 4. The public document: `/api/openapi.json`

**Access:** anyone, as today. No login.

**Paths.** Every public route the app registers, under the configured prefix
(`api.prefix`, default `/api`):

- `GET {prefix}/content` and `GET {prefix}/taxonomy`, the index routes;
- for each collection content type: `GET {prefix}/{default_base_path}` (list)
  and `GET {prefix}/{default_base_path}/{slug}` (item);
- for each singleton (`only_one`) content type: `GET {prefix}/{default_base_path}`;
- for each taxonomy type: `GET {prefix}/taxonomy/{type name}` (list) and
  `GET {prefix}/taxonomy/{type name}/{id}` (item);
- media: `GET {prefix}/media` and `GET {prefix}/media/{id}`;
- `GET {prefix}/openapi.json` itself is not listed.

Paths use OpenAPI's `{param}` form. The app's `:param` form is converted at one
point, for every route alike.

**Parameters.** Exactly what each handler accepts, route by route. The routes
differ:

- **Content lists:** `page`, `per_page`, `include`, sorting
  (`SORTABLE_FIELDS`) and `filter[...]`.
- **Content items:** `include`.
- **Taxonomy lists:** `page` and `per_page` only.
- **Taxonomy items and singleton GETs:** no query parameters.
- **Media list:** `page`, `per_page` and `type`.

`page` is an integer ≥ 1 (default 1) and `per_page` is 1–100 (default 10).
Today those limits are literals, written once in `routes/query-params.ts` and
again in a separate `parsePagination` copy in `routes/media.ts`. This work moves
them into shared constants that both parsers and the document read, so the
documented limits can't drift from the enforced ones. Parsing behavior is
unchanged.

**Responses.** The `{ ok: true, data }` envelope (ADR 0002), with the list
`meta` (`total`, `page`, `per_page`, `total_pages`, `has_next`, `has_prev`).
Errors are `{ ok: false, error: { code, message } }`, listed per status with the
codes that route can return: 400 for invalid query parameters, 404 for items,
429 when rate limiting is configured.

## 5. The admin document: `/admin/api/openapi.json`

**Access** (phase 5 decision, kept): logged-in users only. The route stays
behind the existing `app.use('/admin/api/*', authMiddleware)` guard and the
`mustChangePasswordCheck`, so a request without a valid `auth_token` cookie gets
401, and a user who must change their password gets that 403 like every other
admin route.

**Paths.** The admin routes the app registers:

- content CRUD per type, including the singleton's `POST`, `PUT` upsert,
  `PATCH /{id}` and `DELETE /{id}`;
- taxonomy CRUD per type;
- media (list, item, uploads, presigned URL, confirm, edit, delete);
- users (list, item, create, edit, delete, reset password, change password);
- the `GET /admin/api/content` and `/admin/api/taxonomy` index routes.

**Always left out:**

- `/admin/api/auth/*`. Phase 5 and phase 6 decided that documenting the exact
  cookie names and token structure is "an unnecessary security surface".
- `/admin/api/config` and `/admin/api/schema`, which are internal to the admin
  panel (phase 6).
- `/admin/api/openapi.json` itself.

**Filtered by role.** Each admin route is gated by one permission, its
`requirePermission(...)` middleware. The document served to a user lists a route
only if that user's role holds the route's gate permission. A route with no gate,
such as `POST /admin/api/users/change-password`, is listed for every role.

Some routes check more inside the handler, depending on the request or the
target. These checks don't hide the route. The route is listed by its gate, and
its 403 response describes the condition:

- **Publishing:** content and taxonomy `POST`, `PATCH` and the singleton `PUT`
  also require `content:edit` when the body sets `published: true`. A role with
  `content:create` but not `content:edit` (the sandbox's `writer`) can still
  create drafts, so it sees the route, and the document says publishing needs
  `content:edit`.
- **The singleton `PUT`'s first save** creates the row, so it also requires
  `content:create`.
- **The role hierarchy:** the user routes behind `requireHierarchy()` refuse a
  target user whose role outranks the caller's. The document can't know the
  target.

The gate permission is recorded once, and the registration and the document
both read it (§11). The in-handler conditions are described in the 403 text.
Test 3 in §8 checks each gate against what the route enforces.

**Request bodies.** Each one is exactly what its handler reads:

- **Collection `POST`:** the type's writable fields, plus `slug` (required) and
  `published`.
- **`PATCH`:** the same fields, all optional, with `slug` (collections only) and
  `published`.
- **Singleton `POST` and `PUT`:** the writable fields and `published`, with no
  `slug`.

Programmatic fields (read-only) and removed fields are never in a request body.

**`include` on admin routes.** The admin list parses `include`, but the admin
repositories have no relation map. So every valid relation name is refused
with 400 `INVALID_INCLUDE_FIELD` whenever the page has rows. The admin document
leaves `include` out until that's fixed. Fixing it is a follow-up issue (§10),
not part of this work.

**Errors.** Each route lists the codes it can return. That includes the codes
issue #68 found missing:

- `SLUG_CONFLICT` (409) on collection content `POST` and `PATCH`;
- `INVALID_SLUG_FORMAT` (422) on the same routes;
- `ITEM_IN_USE` (409) on content and taxonomy `DELETE`, singletons included;
- `SINGLETON_ALREADY_EXISTS` (409) on a singleton's `POST`;
- `INSUFFICIENT_PERMISSION` (403) on every permission-gated route.

**Security scheme** (phase 5 decision): `components.securitySchemes.cookieAuth`
(`apiKey` in cookie `auth_token`), applied to every admin route.

## 6. Field schemas

**One schema per shape the API returns, not one per type.** The same type comes
back in different shapes depending on the surface and the route. Each
documented route's response uses the schema of the shape that route returns:

| Shape | Media fields | Paragraph fields | Reference fields | Programmatic fields |
|---|---|---|---|---|
| **Public** (list and item) | always the resolved media object | the id, or the paragraph object when `include` names the field | the id (ids for many-to-many), or the related item when `include` names the field | present |
| **Admin item** (`GET /{id}`, and write responses) | the id | the full paragraph row | the id, or an array of ids for many-to-many | absent |
| **Admin list** | the id | absent | absent for many-to-many; the id for one-to-one | absent |

That table describes how the code behaves today, from the reviewer's reading:
`repositories/content.ts`, `relations.ts`, `routes/content.ts`, and
`loadRelationsForEdit` in `admin/content.ts`. Confirm each cell against a real
response before relying on it. Test 4 in §8 pins every cell. Where a cell turns
out wrong, the document follows the code, not this table.

On the admin list, required relation fields are absent. So that shape marks
every relation field optional or leaves it out, whatever `required` says.
Whether the admin list should return them is a follow-up question (§10), not
something this work changes.

**Rules reused from today's codegen** (`fieldEntrySchema`, `acceptsNull`,
`relationCardinality`), which hold for every shape:

- system fields (`id`, `slug` on collections, `published`, `created_at`,
  `updated_at`);
- a required scalar field must be present. A field that isn't required may be
  absent;
- nullability follows the column, or for a column-less "one" relation, the
  field (`acceptsNull`);
- a list relation is an array and never null.

Codegen's relation types are **not** reused. They type every paragraph as an
object and every reference as an id, which matches none of the shapes above.

**Changes from today's codegen:**

- **Removed fields are skipped** (`field.removed === true`), in every schema
  and request body. The API neither serves nor accepts them
  (`createFieldKeyMap`, `checkFieldValues`), and `core/versions/types.ts` asks
  every consumer that exposes fields to skip them.
- **The builders return Zod schemas, not source text.** Today
  `fieldToZodSchema` returns a string such as `'z.string().nullable()'` for a
  generated file. It becomes a function that returns a Zod schema. The rules
  stay the same; only the output changes.
- **Relations with `include`.** On public routes, a paragraph or reference
  field is its id (or ids) unless `include` names it, and then it's the related
  object. The schema documents both cases. The builder chooses how to express
  that, for example a `oneOf` of the id and the related type's schema. Test 4
  in §8 checks it.

## 7. Building and caching

**When:** lazily. A document is built the first time it is requested, then
kept in memory and reused. Nothing is built at app startup. On Lambda, every
cold start re-runs app setup, and almost no requests are for the docs.

**What gets cached:** one public document, and one admin document per role
name. Roles come from `roles.json` and are fixed for the life of the app.

**Dev reload:** `manguito dev` hot-swaps in a new app from `createCmsApp` when a
schema changes. The cache lives in the app's own closure, so the new app starts
with an empty cache, and no explicit invalidation is needed. A test pins that.

**Cost:** the build walks the registry once and converts the Zod schemas to
OpenAPI JSON. Measure it during implementation, cold and cached, on the sandbox
schema and on the test fixtures, and record the numbers in the PR. If a cold
build is slow enough to matter on a large schema, the fallback is to build the
documents ahead of time in `manguito build`. That is a separate change, not part
of this one.

**Library:** `@hono/zod-openapi` is already a dependency of `api` (it re-exports
`@asteasolutions/zod-to-openapi`'s registry and generator). Use it, or Zod 4's
own JSON Schema output, whichever fits better. No new dependency. Keep the
documents at OpenAPI 3.0.3, the version they declare today.

**Lazy import:** no runtime code imports `@hono/zod-openapi` today. Only the
generated file mentions it. So the document builder module is loaded with a
dynamic `import()` on the first docs request, the way the GraphQL module is
loaded. A Lambda cold start that serves no docs request then never loads the
builder or its library. A test checks that creating the app and serving a
content route doesn't load the builder module.

**`info`:** `title` from the config's `name` (`"<name> Public API"` /
`"<name> Admin API"`). `version` stays `1.0.0`, since the document isn't
versioned (ADR api/0012).

## 8. Keeping it honest: tests

1. **Route parity, public.** Every public route the app registers (from Hono's
   `app.routes`, excluding `{prefix}/openapi.json` and versioned paths) is in
   the public document, and every path in the document is registered.
2. **Route parity, admin.** Every admin route the app registers is either in the
   admin document with its required permission, or on an explicit exclusion
   list (auth, config, schema, openapi). Adding a route without documenting or
   excluding it fails this test.
3. **Role filtering.** For a role without `users:read`, the document has no user
   list route. For a role with every permission, it has all admin routes. A
   no-permission route (`change-password`) appears for every role. A role with
   `content:create` but not `content:edit` sees content `POST`, and that route's
   403 mentions publishing. Each documented gate permission matches what the
   route actually enforces: the request returns 403 `INSUFFICIENT_PERMISSION`
   for a role without it.
4. **Response shapes.** An integration test against the test database calls,
   on seeded data that fills every relation kind (media, a one and a list
   paragraph, one-to-one and many-to-many references, a programmatic field):
   - each public route, with and without `include`;
   - the admin list and item GETs, without `include`;
   - an admin `POST` and `PATCH`.

   Each response must match its documented schema, in each of §6's shapes.
5. **Removed fields.** A schema with a tombstoned field: the field is absent
   from every schema and request body in both documents.
6. **Access.** `/admin/api/openapi.json` returns 401 without a login.
   `/api/openapi.json` returns 200 without one.
7. **Prefix.** With `api.prefix: '/v2api'`, every public path starts with
   `/v2api`.
8. **Caching.** The second request returns the same object without rebuilding.
   A new app from `createCmsApp` (the dev hot-swap) builds its own document from
   its registry.

Each test should be written to fail against today's stub first.

## 9. Removals

- **`routes.ts` codegen.** `manguito build` and `manguito dev` stop writing
  `routes.ts`. `packages/cli/src/codegen/routes.ts` is deleted.
- **The api package's `./codegen` export** (`generateRoutes`,
  `generateContentSchema`, `fieldToZodSchema` as string builders). The subpath
  is removed from `package.json` and `tsup.config.ts`. The schema builders move
  into the api's runtime code, which no longer emits source text.
- **The hand-built stub** in `app.ts`.

**Release:**

- **api:** a **minor** bump. Removing the `./codegen` export is breaking for
  anyone who imports it, even if that's unlikely. The changeset says so and
  points to the served documents.
- **cli:** a patch, since it no longer writes a file nothing used.
- **Existing projects:** their `.manguito/routes.ts` and
  `dist/generated/routes.ts` are leftovers. The changeset notes they can be
  deleted. The CLI doesn't delete them.

## 10. Docs to update with the implementation

- **New ADR** `docs/adr/api/0013-runtime-openapi-documents.md`. It records the
  runtime build, the role-filtered admin document and the removal of
  `routes.ts`. It supersedes the "Codegen Pipeline" section of
  `docs/decisions/phase-05/phase-05-openapi.md`, which gets a pointer to it.
- **`packages/api/CONTEXT.md`:** the OpenAPI description.
- **#68:** closed by the implementation PR. Its "served docs" decision is this
  document. Its schema gaps are covered by §5 and §6.
- **Follow-up issues** (filed, not done here):
  - Core's `api.collection_path` / `api.item_path` describe paths the app
    doesn't serve, and nothing reads them once codegen is gone. Decide whether
    to drop or correct them.
  - The admin list's `include` refuses every valid relation with 400
    `INVALID_INCLUDE_FIELD` when the page has rows, because the admin
    repositories have no relation map.
  - The admin list leaves out paragraph and many-to-many fields, required ones
    included. Decide whether that's intended for list views.

## 11. Left to the builder

- Where the document builder and the admin path builder (§2) live in
  `packages/api/src`, and how their files are split.
- How each admin route's required permission is recorded once, so the
  registration and the document both read it. For example, a small table both
  use, or a wrapper around `requirePermission` that also records the route.
  The constraint: the permission must not be written twice in two places that
  can disagree.
- How the `include` union is expressed in OpenAPI (§6).
- The wording of summaries, descriptions and tags. Tags are the type's label,
  as today.
