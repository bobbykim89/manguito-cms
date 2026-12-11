---
status: accepted
---

# The OpenAPI documents are built at runtime, on first request, from the app's own routes

The app serves two OpenAPI 3.0.3 documents: the public one at `{prefix}/openapi.json` and the admin one at `/admin/api/openapi.json`. Both are built inside the running app from the parsed registry and the paths the routes are registered with. Nothing is generated at build time. This supersedes the "Codegen Pipeline" section of the [phase 5 OpenAPI decision](../../decisions/phase-05/phase-05-openapi.md). Design: [docs/v2/openapi-docs.md](../../v2/openapi-docs.md).

**Built lazily and cached.** `app.ts` loads `openapi/handler.ts` with a dynamic `import()` on the first docs request, the way it loads the GraphQL module. A cold start that serves no docs request never loads the builder or `@hono/zod-openapi`. `createOpenApiDocuments` builds each document the first time it is asked for and keeps it in memory: one public document, and one admin document per role name. Roles come from `roles.json` and are fixed for the life of the app. The cache lives in `createCmsApp`'s closure, so an app that `manguito dev` swaps in after a schema change starts with an empty cache. A failed import is not cached: that request answers 500, and the next docs request tries again.

**One admin document per role.** The admin document lists a route only if the reader's role holds that route's gate permission. A route with no gate, such as change-password, is listed for every role. Each gated operation carries its permission in an `x-permission` extension. Checks a handler makes beyond its gate (publishing needs `content:edit`, a singleton's first save needs `content:create`, the role hierarchy) don't hide the route; its 403 response describes them. `ADMIN_EXCLUDED` (in `admin-document.ts`) lists the admin routes never documented: the auth routes, `/admin/api/config`, `/admin/api/schema` and the document itself.

**Gates are read from `app.routes`.** `requirePermission(p)` and `requireHierarchy()` tag the middleware they return. `routeGates` (`route-gates.ts`) reads those tags from the `RouterRoute` entries Hono records for each registered route. The document never writes a permission down itself, so it cannot disagree with what the route enforces. A route the document's table names but the app doesn't register is a programmer error and throws.

**Paths come from the route builders.** The public document uses `createPublicPaths` and `createVersionedPaths`, and the admin document uses `createAdminPaths`, the same builders the routes register with. Core's parsed schema used to carry `api.collection_path` and `api.item_path`, which matched none of these routes; nothing read them, and core dropped them (#101).

**`routes.ts` and `./codegen` are removed.** `manguito build` and `manguito dev` no longer write `.manguito/routes.ts` or `dist/generated/routes.ts`. That file's paths matched none the app served, and nothing read it. The api package's `./codegen` subpath export (`generateRoutes`, `generateContentSchema`, the string-building `fieldToZodSchema`) is gone. Its field rules live on in `field-schemas.ts`, which returns Zod schemas instead of source text.

The module, in `packages/api/src/openapi/`:
- `handler.ts`: `createOpenApiDocuments`, the per-app cache;
- `public-document.ts` and `admin-document.ts`: one builder per document;
- `document-parts.ts`: shared parameters, path conversion and response helpers;
- `field-schemas.ts`: one schema per type and response shape, request bodies and envelopes;
- `route-gates.ts`: `routeGates`.

## Considered Options

- **Keep generating at build time and fix the generator.** Rejected. `generateRoutes(registry)` never sees the config, so it can't apply `api.prefix`, and its paths came from core fields the app doesn't use. Patching it would polish a file nobody reads.
- **Move every route to `app.openapi(createRoute(...))`.** Rejected. The route definitions would then validate requests with Zod, which changes the error codes and messages clients get today.
- **Build both documents at startup.** Rejected. On Lambda every cold start re-runs app setup, and almost no requests are for the docs.
- **Write each admin route's permission in a table the registration and the document both read.** Rejected in favour of tagging the middleware. A tag can't drift from the middleware that enforces it, and each registrar keeps calling `requirePermission` as it did.
- **Use `@asteasolutions/zod-to-openapi` directly.** Rejected. `@hono/zod-openapi` does not re-export its `OpenAPIRegistry` or `OpenApiGeneratorV3`, and depending on it directly would add a dependency. A throwaway `new OpenAPIHono()` per document gives the same registry (`.openAPIRegistry.registerPath`) and generator (`getOpenAPIDocument`).

## Consequences

- Measured costs, on the sandbox schema and the test fixtures (source builds, so the import time is an upper bound for `dist`):
  - importing the handler module: about 40 ms, once per app;
  - a cold build of the public document: 31–45 ms;
  - a cold build of the admin document: 62–91 ms per role for a role holding every permission, 32–42 ms for a viewer;
  - a cached read: under 0.02 ms.

  If a cold build grows slow enough to matter on a large schema, the fallback is to build the documents ahead of time in `manguito build`.
- Drift fails CI. Parity tests (`packages/api/src/openapi/__tests__/document-parity.integration.test.ts`) compare each document with `app.routes`. An undocumented route fails the build, and so does a documented route the app doesn't serve. An admin route must be documented or listed in `ADMIN_EXCLUDED`.
- Response schemas follow what the API actually serves, which an integration test (`packages/api/src/openapi/__tests__/response-shapes.integration.test.ts`) pins against real responses. Timestamps are Postgres timestamp text, not ISO 8601, and float fields are decimal strings. The admin list and the admin write responses share one shape, the stored row (`admin-row`).
- The documents are not versioned ([ADR api/0012](./0012-multi-version-public-api.md)). They list only the working schema's unversioned paths, plus media.
- Existing projects keep stale `.manguito/routes.ts` and `dist/generated/routes.ts` files. They can be deleted; the CLI doesn't delete them.
