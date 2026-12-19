# @bobbykim/manguito-cms-cli

## 0.16.0

### Minor Changes

- 80135c9: - The Node server `manguito build` generates serves the admin panel only for the admin prefix's own path segments. `/administrator` next to the default `/admin` prefix used to get the panel's page and now gets a 404 (#181). Rebuild to pick this up.
  - **Breaking:** `manguito build`, `dev` and `validate` stop with a guided error when `admin.prefix` or `api.prefix` overlaps `/uploads` (#182), on every deploy target. Such a config used to build, then hide the admin panel or the uploaded files under `manguito dev` and `manguito start`. Move the prefix elsewhere, such as `/admin` or `/api`.

### Patch Changes

- cf3579e: The generated `src/manguito-env.d.ts` types media fields as `MediaValue` instead of `MediaValue | Omit<MediaValue, 'reference_count'>`, since no public read carries the count any more.

  **Upgrade note:** run `manguito types` (or start `manguito dev`) to regenerate the committed file. `manguito validate` fails while it is out of date.

- Updated dependencies [80135c9]
- Updated dependencies [cf3579e]
- Updated dependencies [cf3579e]
  - @bobbykim/manguito-cms-api@0.13.0
  - @bobbykim/manguito-cms-core@0.15.0
  - @bobbykim/manguito-cms-admin@0.7.3
  - @bobbykim/manguito-cms-db@0.5.1

## 0.15.0

### Minor Changes

- 4a0010f: A custom `admin.prefix` now works. The admin panel's API calls used to go to `<prefix>/api` while the server only served `/admin/api`, so signing in failed under `manguito start`, Lambda and Vercel, and `manguito dev` ignored the prefix and served the panel at `/admin`. Now the panel and its API both follow `admin.prefix` everywhere. Rebuild with `manguito build` to pick up the fix. On Vercel, also update the `vercel.json` rewrites and the static staging directory to the new prefix (docs/deployment/vercel.md).

  Every command now checks the config's prefixes when it loads it: an `admin.prefix` that overlaps `api.prefix` or `/graphql`, including an `api.prefix` nested under the admin prefix that used to be accepted, stops `manguito build`, `validate` and `dev` with a guided error before anything is deployed or written to the database.

### Patch Changes

- 833ba70: GraphQL now works under `manguito start`: the server `manguito build` generates used to send `/graphql` and `/graphql/<version>` to the admin panel, which answered 404. Under `manguito dev`, versioned endpoints such as `/graphql/v1` reach the API instead of the admin panel. Both servers also match `api.prefix` only as whole path segments, so a prefix such as `/a` no longer sends admin pages to the API. Rebuild with `manguito build` to pick up the fix.
- 2785582: `version:create`, `version:list`, `dev` and `build` now normalize `api.prefix` the way the server does. A config built without `createAPIAdapter`, such as one with `prefix: ''`, used to make the CLI print paths the server doesn't serve, and made `dev` and the built server send admin pages to the API.
- 3aeb89e: `manguito migrate`, `manguito migrate --dry-run` and `manguito dev` now stop with drizzle-kit's error and exit 1 when drizzle-kit prints an error and exits 0, for example when the generated Drizzle schema doesn't compile. Before, `migrate` reported "No new migration files generated" and `dev` started on a database that didn't match the schema. A `dev` schema reload prints the error and keeps serving the last good schema.
- 9d2bf8a: Without a terminal, `manguito migrate` and `manguito migrate --dry-run` exit 1 with `MIGRATION_NEEDS_TERMINAL` and how to fix it, instead of reporting success with no migration, when drizzle-kit needs to ask whether a column or table was renamed. `manguito dev` exits 1 at startup with `PUSH_NEEDS_TERMINAL` in the same case; a schema reload reports it and keeps serving the last good schema.
- Updated dependencies [4a0010f]
- Updated dependencies [833ba70]
- Updated dependencies [2785582]
- Updated dependencies [d48b751]
- Updated dependencies [139413d]
- Updated dependencies [139413d]
- Updated dependencies [24d45a7]
- Updated dependencies [40549de]
- Updated dependencies [40549de]
- Updated dependencies [40549de]
- Updated dependencies [c9d50cb]
- Updated dependencies [c2031fc]
- Updated dependencies [a5348b3]
- Updated dependencies [a5348b3]
  - @bobbykim/manguito-cms-api@0.12.0
  - @bobbykim/manguito-cms-db@0.5.0
  - @bobbykim/manguito-cms-core@0.14.0
  - @bobbykim/manguito-cms-admin@0.7.2

## 0.14.0

### Minor Changes

- ab0b2fb: Typed `ctx` for programmatic resolvers. `manguito types` generates `src/manguito-env.d.ts` from your schema, and `manguito dev` writes and refreshes it as the schema changes. `manguito validate` fails when the file is stale and warns when it is missing. `manguito types` and `manguito validate` warn when `tsconfig.json` (or a tsconfig it references) does not load the file. The first generation can surface type errors in existing resolvers that were previously untyped. `dev` and `build` skip declaration files (`.d.ts`) when collecting resolvers from `programmatic.dir`, so the generated file can sit beside them.

### Patch Changes

- 2defd18: The programmatic resolver loader accepts batch-only definitions.
- Updated dependencies [b9c99e1]
- Updated dependencies [9ef259d]
- Updated dependencies [2defd18]
- Updated dependencies [2defd18]
- Updated dependencies [b0ef420]
- Updated dependencies [c0b8184]
  - @bobbykim/manguito-cms-api@0.11.0
  - @bobbykim/manguito-cms-core@0.13.0
  - @bobbykim/manguito-cms-admin@0.7.1
  - @bobbykim/manguito-cms-db@0.4.1

## 0.13.0

### Minor Changes

- d79d135: Require Node.js 24 or later. Every package's `engines.node` is now `>=24.0.0`, and projects that `npm create @bobbykim/manguito` scaffolds require Node 24 too, with `@types/node` `^24.0.0`. Node 22 leaves long-term support in April 2027.

  **Breaking:** on Node 22, npm warns that the packages don't support your Node version, and it refuses to install them if you set `engine-strict`. Upgrade to Node 24 first, ideally to 24.24.0 or later, which carries the December 9, 2026 security fixes. In an existing scaffolded project, also raise `engines.node` and `@types/node` in your `package.json`.

### Patch Changes

- 38d2727: Creating or editing a user through the API now refuses a malformed email with `422 VALIDATION_ERROR`, as `manguito createsuperuser` and `manguito dev` already did. A user whose stored email predates the check can still be edited while their email is sent back unchanged. Core exports `isValidEmail`, the one format check the API and the CLI now share.
- 9183ca9: `manguito createsuperuser`, the first-run admin prompt in `manguito dev`, and `manguito users promote` / `demote` now trim and lowercase the email, as the API does. A superuser created as `Admin@Example.com` used to be stored as typed: they couldn't log in, and the API's duplicate-email check didn't catch them. Core exports `normalizeEmail`, the one rule the API and the CLI now share.

  Login, the CLI's user lookups and `createsuperuser`'s duplicate check now match stored emails case-insensitively, so a superuser an older CLI stored as typed can log in and is still found. The first-run admin prompt in `manguito dev` now checks the email's format and refuses one another user already has, as `createsuperuser` does, instead of crashing on the database's unique constraint.

- 89fe5ec: The api serves real OpenAPI documents. `GET /api/openapi.json` describes every public route, and `GET /admin/api/openapi.json` describes the admin routes the signed-in user's role may call, with request bodies and response schemas built from the schema registry. Each document is built on its first request and cached for the life of the app. **Breaking:** the `@bobbykim/manguito-cms-api/codegen` export (`generateRoutes`, `generateContentSchema`, `fieldToZodSchema`) is removed; the served documents replace it.

  `manguito build` and `manguito dev` no longer generate `routes.ts`, which nothing used. Existing projects can delete their leftover `.manguito/routes.ts` and `dist/generated/routes.ts`; the CLI doesn't remove them.

- Updated dependencies [ce83d0f]
- Updated dependencies [6cf4ac7]
- Updated dependencies [d39f217]
- Updated dependencies [9f868df]
- Updated dependencies [e95bdb7]
- Updated dependencies [e2c1254]
- Updated dependencies [105c361]
- Updated dependencies [6a96664]
- Updated dependencies [38d2727]
- Updated dependencies [d3083c8]
- Updated dependencies [38d2727]
- Updated dependencies [b809880]
- Updated dependencies [e7d013a]
- Updated dependencies [d79d135]
- Updated dependencies [9183ca9]
- Updated dependencies [57242ac]
- Updated dependencies [38d2727]
- Updated dependencies [99e21bc]
- Updated dependencies [57242ac]
- Updated dependencies [89fe5ec]
- Updated dependencies [8ff1225]
- Updated dependencies [40a1706]
- Updated dependencies [37d2a7f]
- Updated dependencies [39da529]
- Updated dependencies [7e0b483]
  - @bobbykim/manguito-cms-api@0.10.0
  - @bobbykim/manguito-cms-core@0.12.0
  - @bobbykim/manguito-cms-db@0.4.0
  - @bobbykim/manguito-cms-admin@0.7.0

## 0.12.3

### Patch Changes

- Updated dependencies [e349a88]
- Updated dependencies [9729712]
- Updated dependencies [4cea14b]
  - @bobbykim/manguito-cms-db@0.3.2
  - @bobbykim/manguito-cms-admin@0.6.5
  - @bobbykim/manguito-cms-core@0.11.2
  - @bobbykim/manguito-cms-api@0.9.6

## 0.12.2

### Patch Changes

- a6be609: Saves close together in `manguito dev` now run one reload at a time, and a burst of saves runs at most one more reload.

  Every command now parses the project's schemas through one loader. Their output and exit codes are unchanged.

- Updated dependencies [b24ace2]
  - @bobbykim/manguito-cms-db@0.3.1
  - @bobbykim/manguito-cms-api@0.9.5

## 0.12.1

### Patch Changes

- Updated dependencies [27a20fc]
  - @bobbykim/manguito-cms-admin@0.6.4

## 0.12.0

### Minor Changes

- 061fe80: `manguito migrate` now rebuilds after a manguito upgrade, so codegen changes reach your migration without a schema edit.

  - `manguito migrate` rebuilds when the installed manguito packages changed since the last build. `build` records their versions in `dist/generated/manguito-versions.json`.
  - `manguito dev` adds link constraints before pushing the schema.
  - Validation refuses schemas whose constraint names collide in Postgres.

### Patch Changes

- Updated dependencies [5dfe7e7]
- Updated dependencies [ae78f83]
- Updated dependencies [4319762]
  - @bobbykim/manguito-cms-core@0.11.1
  - @bobbykim/manguito-cms-api@0.9.4
  - @bobbykim/manguito-cms-db@0.3.0
  - @bobbykim/manguito-cms-admin@0.6.3

## 0.11.4

### Patch Changes

- Updated dependencies [0e1d589]
- Updated dependencies [e937dff]
  - @bobbykim/manguito-cms-admin@0.6.2
  - @bobbykim/manguito-cms-api@0.9.3

## 0.11.3

### Patch Changes

- 9793dd5: `manguito validate`, `dev`, `build` and the `version:*` commands report two schema types or many-to-many fields that would share a database table (`TABLE_NAME_COLLISION`), and two field names that would share a column. Such a schema used to fail later with a confusing codegen or migration error.
- Updated dependencies [9793dd5]
  - @bobbykim/manguito-cms-core@0.11.0
  - @bobbykim/manguito-cms-admin@0.6.1
  - @bobbykim/manguito-cms-api@0.9.2
  - @bobbykim/manguito-cms-db@0.2.1

## 0.11.2

### Patch Changes

- Updated dependencies [7f5f466]
  - @bobbykim/manguito-cms-admin@0.6.0

## 0.11.1

### Patch Changes

- 392f23a: `manguito migrate --dry-run` no longer writes migration files. It used to run drizzle-kit generate for real, leaving the new `.sql` file, its snapshot and a journal entry in `migrations/`, while printing that nothing was written. The dry run now previews without writing, and shows everything `migrate` would apply: migrations generated earlier but not yet applied, as well as the one it would generate now, with their SQL. It lists destructive operations without asking "Apply anyway?", since nothing is applied.

  `manguito migrate` now checks every migration it is about to apply for destructive operations, not only the ones it generated in that run. A destructive migration left in `migrations/` by an earlier dry run used to be applied with no warning.

- Updated dependencies [392f23a]
  - @bobbykim/manguito-cms-db@0.2.0
  - @bobbykim/manguito-cms-api@0.9.1

## 0.11.0

### Minor Changes

- 7f0bfc6: Ships ordered `many-to-many` lists (core and api). **Run `manguito migrate` before deploying this version**: it adds an `order` column to each link table, which every read and write of those types now uses.

### Patch Changes

- Updated dependencies [56bfb56]
- Updated dependencies [7f0bfc6]
- Updated dependencies [7f0bfc6]
- Updated dependencies [53ae9ec]
  - @bobbykim/manguito-cms-admin@0.5.4
  - @bobbykim/manguito-cms-api@0.9.0
  - @bobbykim/manguito-cms-core@0.10.0
  - @bobbykim/manguito-cms-db@0.1.10

## 0.10.1

### Patch Changes

- 062a289: `manguito dev` keeps running when an edit breaks something. A schema parse error (a typo in a schema file, roles.json or routes.json), a reference error, an invalid version model, or a resolver file that fails to import used to stop the dev server, or left its watcher dead. Now dev prints the error in full, with file and message, and keeps serving the last good version.

  Startup and reload run the same checks, in the same order, before writing anything. A rejected edit no longer rewrites the `.manguito` files. At startup, an invalid version model is refused before the database is migrated. The exception is a failed drizzle-kit push, which still comes after the files are rewritten, because the push reads the new `schema.ts`.

## 0.10.0

### Minor Changes

- c8a3423: `manguito dev`, `manguito build` and the `version:*` commands now run the same cross-reference validation as `manguito validate`, and stop on its errors before writing anything (`dev` keeps serving the last good schema when an edit introduces one, and `version:create` writes no snapshot). Before, only `validate` caught unknown or wrong-type references, circular paragraphs, media size limits, and the new `UNSUPPORTED_RELATION` (a `many-to-many` reference on a paragraph type, whose links were never stored). A project with such an error now fails these commands until it is fixed.

### Patch Changes

- Updated dependencies [c8a3423]
  - @bobbykim/manguito-cms-core@0.9.0
  - @bobbykim/manguito-cms-admin@0.5.3
  - @bobbykim/manguito-cms-api@0.8.4
  - @bobbykim/manguito-cms-db@0.1.9

## 0.9.1

### Patch Changes

- Updated dependencies [cfe58c1]
  - @bobbykim/manguito-cms-api@0.8.3

## 0.9.0

### Minor Changes

- 95b3816: Ships core 0.8.0 and the taxonomy relation support. The CLI pins its dependencies at exact versions, so this release is a minor: `manguito migrate` now generates the link tables for many-to-many fields on taxonomy types, which projects with such fields need to apply after upgrading.

### Patch Changes

- Updated dependencies [e4017d4]
- Updated dependencies [e4017d4]
- Updated dependencies [ccd816a]
- Updated dependencies [ccd816a]
  - @bobbykim/manguito-cms-admin@0.5.2
  - @bobbykim/manguito-cms-api@0.8.2
  - @bobbykim/manguito-cms-core@0.8.0
  - @bobbykim/manguito-cms-db@0.1.8

## 0.8.2

### Patch Changes

- Updated dependencies [125d91a]
  - @bobbykim/manguito-cms-api@0.8.1

## 0.8.1

### Patch Changes

- Updated dependencies [7e73e93]
  - @bobbykim/manguito-cms-admin@0.5.1

## 0.8.0

### Minor Changes

- ae39108: `manguito validate`, `build` and `dev` print a warning for each reference that uses the deprecated `one-to-many`. Warnings do not change the exit code.

  **Breaking (through dependencies):** this release pins the new `@bobbykim/manguito-cms-core`, `-api` and `-admin` minors, which change relation shapes. `manguito migrate` now generates `ON DELETE RESTRICT` for required references. See those packages' changelogs before upgrading.

### Patch Changes

- Updated dependencies [ae39108]
- Updated dependencies [ae39108]
- Updated dependencies [ae39108]
  - @bobbykim/manguito-cms-admin@0.5.0
  - @bobbykim/manguito-cms-api@0.8.0
  - @bobbykim/manguito-cms-core@0.7.0
  - @bobbykim/manguito-cms-db@0.1.7

## 0.7.0

### Minor Changes

- 891ad8d: Make the schema version lifecycle say what it does, and make `validate` check it.

  - `manguito version:create` replaces `version:cut`. It freezes the working
    schema exactly as before. On a project with no versions it explains that the
    working schema is already v1 and becomes v2, and it now lists the working
    schema among the live versions.
  - The success output changed. It used to read "Froze the working schema as vN
    at ..." and now reads "Created vN at ...", and the "Live:" line now includes
    the working schema. A script that greps the old `version:cut` output must
    update.
  - `manguito version:cut` still works as a hidden alias. It prints a
    deprecation notice on stderr and will be removed in a future release.
  - New `manguito version:list` shows every live version, its path, and how many
    fields have been renamed, removed, added or restored since.
  - `manguito validate` now rejects the version errors `manguito build` rejects:
    a broken snapshot, a field type changed while a version is live, a column a
    live version needs, and a leftover removed field. A schema that passed
    `validate` before may now fail it.
  - `manguito build` checks the version model before writing any generated
    file, so a failed build no longer leaves partial output in `dist/generated`.

## 0.6.2

### Patch Changes

- Updated dependencies [22d644a]
  - @bobbykim/manguito-cms-api@0.7.0

## 0.6.1

### Patch Changes

- Updated dependencies [0241b2b]
  - @bobbykim/manguito-cms-core@0.6.0
  - @bobbykim/manguito-cms-api@0.6.0
  - @bobbykim/manguito-cms-admin@0.4.3
  - @bobbykim/manguito-cms-db@0.1.6

## 0.6.0

### Minor Changes

- 33ab5f7: Every live schema version of the public read contract now gets its own route prefix — `/api/v1/blog` and `/api/v3/blog` serve the same database row under whatever field names that version's schema declared, so a consumer can pin a version and keep receiving its exact shape after later versions are cut.

  `/api/*` with no version segment still works: it resolves to the current version. Once more than one version is live, it (and any older live version's own prefix) carries `Deprecation: true` and a `Link: <...>; rel="successor-version"` naming the current version's root; the unversioned path additionally carries a `Warning: 299` explaining that it floats and will move under the consumer the next time a version is cut. A project that has never cut a version sees no new headers, and no previously-working URL changes behaviour — though `/api/v1/*` and the version-segment catch-all's JSON responses are new surface that did not exist before this release. A version number that was cut and later retired answers `410 VERSION_RETIRED`; one that was never cut answers `404 VERSION_NOT_FOUND` — both in the standard `{ ok, error }` envelope, naming the live versions.

  Media and the OpenAPI document are not versioned: `MediaItem` is a fixed shape the schema never touches, and one OpenAPI document already describes every live version.

  The version model is computed by `manguito build` (and by `manguito dev`, on first start and every hot reload) and baked beside the generated registry, since the api has no filesystem access to the schema at runtime — every generated server always passes a real model, single-version or not. The api's own identity-model fallback (`current: 'v1', live: ['v1'], projections: {}`) only ever applies to a `createCmsApp({ ... })` call built by hand with `versions` omitted entirely, so that caller keeps working unversioned; it is not something a generated project ever falls back to. Either way, an existing project that has never run `version:cut` keeps every previously-working URL behaving exactly as before.

  Known boundary: paragraph types have no per-version projection, so nested paragraph content, programmatic fields and many-to-many references always follow the current schema's field names, regardless of which version prefix served the request. `manguito version:diff` does report a paragraph field's rename, which the served contract will not honour — pin-and-diff workflows should not rely on it for paragraph fields.

### Patch Changes

- Updated dependencies [33ab5f7]
  - @bobbykim/manguito-cms-api@0.5.0

## 0.5.0

### Minor Changes

- 4f79f93: Add the schema version lifecycle to the CLI: `version:diff` shows what cutting would freeze, `version:cut` freezes the working schema as a new version after confirmation, and `version:retire <version>` stops serving a cut version.

  Core gains two exports the commands need: `describeSchemaChange`, a pure classification of the difference between two schema versions keyed by column (so a rename reads as a rename, not as a delete plus an add), and `loadVersionSnapshots`, extracted from what `loadVersionModel` already did internally so a caller can reach a snapshot's registry.

  `version:retire` refuses to retire the highest-numbered snapshot: `current` is derived as highest + 1, so retiring it would renumber the working schema onto an already-published version number, and a consumer pinned to it would silently receive a different contract. Cutting first makes it retirable.

### Patch Changes

- Updated dependencies [4f79f93]
  - @bobbykim/manguito-cms-core@0.5.0
  - @bobbykim/manguito-cms-admin@0.4.2
  - @bobbykim/manguito-cms-api@0.4.3
  - @bobbykim/manguito-cms-db@0.1.5

## 0.4.6

### Patch Changes

- Updated dependencies [7a0036e]
- Updated dependencies [7a0036e]
  - @bobbykim/manguito-cms-core@0.4.0
  - @bobbykim/manguito-cms-api@0.4.2
  - @bobbykim/manguito-cms-admin@0.4.1
  - @bobbykim/manguito-cms-db@0.1.4

## 0.4.5

### Patch Changes

- Updated dependencies [8815030]
  - @bobbykim/manguito-cms-api@0.4.1

## 0.4.4

### Patch Changes

- Updated dependencies [0c33ab7]
  - @bobbykim/manguito-cms-api@0.4.0

## 0.4.3

### Patch Changes

- Updated dependencies [ba64bc8]
  - @bobbykim/manguito-cms-api@0.3.3

## 0.4.2

### Patch Changes

- Updated dependencies [15e20be]
  - @bobbykim/manguito-cms-api@0.3.2

## 0.4.1

### Patch Changes

- Updated dependencies [ffad479]
- Updated dependencies [ffad479]
- Updated dependencies [cc4950c]
  - @bobbykim/manguito-cms-api@0.3.1
  - @bobbykim/manguito-cms-admin@0.4.0

## 0.4.0

### Minor Changes

- cf9e77a: Add an opt-in GraphQL public API: a query-only surface generated from the schema registry and served at `POST /graphql`, alongside (not replacing) the REST API.

  Enable it in `manguito.config.ts`:

  ```ts
  api: createAPIAdapter({
    graphql: { enabled: true },
    // maxDepth: 8, maxComplexity: 1000, graphiql/introspection: dev-only
  });
  ```

  Each content type gets a collection query and a single-item query — `blogPosts(page, perPage, sortBy, sortOrder, filter)` returning `{ data, meta }`, and `blogPost(slug)`; `only_one` types expose a singular query, and taxonomy types get `categories(...)` / `category(id)`. Pagination, sorting, filtering and error codes mirror the REST contract, so the two surfaces stay consistent. GraphQL types are PascalCase and fields camelCase (`created_at` → `createdAt`), while enum _values_ are never translated — an enum becomes a real GraphQL enum when every value is a valid identifier, otherwise the field is exposed as `String`.

  Relations resolve as nested fields to arbitrary depth, batched per request through a DataLoader over the existing relation queries, so a nested selection does not produce N+1 queries. Programmatic fields resolve lazily and only when selected. Reads go through the same published-only repositories the public REST routes use, so drafts are never reachable.

  Because a public GraphQL endpoint can be abused in ways fixed REST routes cannot, query-cost limits ship on by default (depth, cost, alias, directive and token caps via GraphQL Armor), the endpoint reuses the existing list-endpoint rate limiter, and introspection plus the GraphiQL explorer default to development only. Enabling GraphiQL also relaxes the Content-Security-Policy for the `/graphql` path alone so the explorer can load; every other route keeps the strict policy.

  The module is isolated behind the `@bobbykim/manguito-cms-api/graphql` subpath export and loaded dynamically, so `graphql`/`graphql-yoga` are not pulled in unless the feature is enabled. `core` gains one additive optional field (`APIAdapter.graphql`) plus the `GraphQLModuleConfig` / `ResolvedGraphQLConfig` types; the CLI threads the option through `dev` and `build` and routes `/graphql` to the API in the dev server. Existing configs are unaffected — with no `graphql` option, nothing mounts and no dependency loads. The admin panel is unchanged and remains REST-only. See `docs/v2/graphql-module.md`.

### Patch Changes

- Updated dependencies [cf9e77a]
- Updated dependencies [cf9e77a]
  - @bobbykim/manguito-cms-core@0.3.0
  - @bobbykim/manguito-cms-api@0.3.0
  - @bobbykim/manguito-cms-admin@0.3.1
  - @bobbykim/manguito-cms-db@0.1.3

## 0.3.0

### Minor Changes

- bec08d5: Add programmatic fields: schema fields whose value is computed at read time by a TypeScript resolver, with no database column.

  Declare a field with `"type": "programmatic"` and bind a resolver in `src/programmatic/` via `programmaticField({ schema, field }, (ctx) => ...)`. Resolvers read same-record data through `ctx.get()` / `ctx.record` and run when an item is read through the public API. Options include opt-in per-field TTL caching (`cache.ttl`), list-endpoint opt-in (`on_list`), a static `fallback`, and a per-resolver `timeout`; a failing or timed-out resolver degrades to its fallback at HTTP 200 rather than failing the response. Bindings are validated at startup, and the field renders as a read-only placeholder in the admin. Supported on content and taxonomy types. See `docs/programmatic-fields.md`.

### Patch Changes

- Updated dependencies [bec08d5]
  - @bobbykim/manguito-cms-core@0.2.0
  - @bobbykim/manguito-cms-api@0.2.0
  - @bobbykim/manguito-cms-admin@0.3.0
  - @bobbykim/manguito-cms-db@0.1.2

## 0.2.2

### Patch Changes

- ad4708c: Fix `manguito dev` returning 403 for the admin panel's `@fontsource` font files ("outside of Vite serving allow list") in installed projects. The admin (Vite root) resolves deep inside `node_modules/.pnpm`, so Vite's default file-serving allow list didn't cover sibling dependencies like the fonts. `dev` now sets `server.fs.allow` to the project root and the detected workspace root, so the fonts (and other project deps) are served. Serving behavior is otherwise unchanged.

## 0.2.1

### Patch Changes

- 92b4d59: Fix the admin panel failing (404 in `manguito dev`, unbuildable in `manguito build`) in installed projects. `dev`/`build` build the admin by running Vite against the admin package, but it previously shipped only `dist/`. The admin package now publishes its Vite source (`index.html`, `src/`, `public/`, `vite.config.ts`) and promotes its build toolchain (`vite`, `@vitejs/plugin-vue`, `@tailwindcss/vite`, `tailwindcss`) to dependencies, and the CLI is aligned to Vite 8 to match the admin. `dev`/`build`/`start` behavior is unchanged.
- Updated dependencies [92b4d59]
  - @bobbykim/manguito-cms-admin@0.2.0

## 0.2.0

### Minor Changes

- 32d267a: Remove the `manguito init` command. Project scaffolding now lives in the dedicated `@bobbykim/create-manguito` package — run `npm create @bobbykim/manguito my-app`. This is a breaking change to the CLI (the `init` command no longer exists).

## 0.1.2

### Patch Changes

- e8d0790: Fix `manguito init` scaffolding a broken project (shipped in 0.1.1). The tsup build copied templates with `cp -r src/templates dist/templates`, which nests into `dist/templates/templates` when the target already exists (e.g. a turbo-cached `dist`). The published bundle then scaffolded a stray `templates/` folder plus duplicate `.env.example`/`.gitignore` at the project root. The copy is now an idempotent remove-then-copy via Node's `fs`, so `dist/templates` is always a flat, correct mirror of the source templates.

## 0.1.1

### Patch Changes

- 47e5bd6: Fix `npx @bobbykim/manguito-cms-cli` failing with "Cannot find module 'typescript'". The CLI uses `tsup`/`vite` at runtime to build user projects, but `typescript` (required by `tsup`) was only a devDependency, so it was missing from installs. `typescript` is now a runtime dependency, and the duplicated `tsup` devDependency was removed.

  Fix `manguito init` generating an invalid `manguito.config.ts`. The chosen storage adapter was interpolated as a bare word (`storage: local,` — an undefined identifier) instead of a factory call. The scaffolder now emits the correct `createLocalAdapter()` / `createS3Adapter()` / `createCloudinaryAdapter()` call, imports only the chosen adapter, and writes the matching storage variables into `.env.example`.

  Scaffolded projects now include `@types/node` and set `types: ["node"]` in `tsconfig.json`, so `manguito.config.ts` (which reads `process.env`) typechecks cleanly out of the box.

  Also add `homepage`, `repository`, `license` (MIT), and `author` metadata to all packages.

- Updated dependencies [47e5bd6]
  - @bobbykim/manguito-cms-core@0.1.1
  - @bobbykim/manguito-cms-db@0.1.1
  - @bobbykim/manguito-cms-api@0.1.1
  - @bobbykim/manguito-cms-admin@0.1.1

## 0.1.0

### Minor Changes

- e79ac5e: Initial public release (0.1.0).

  Schema-driven headless CMS: define content types as JSON/YAML and the database
  tables, REST API, and admin panel are generated from them. Includes the schema
  parser and field-type registry (core), Drizzle/Postgres codegen and migrations
  (db), the Hono API with route generation, storage adapters, and JWT auth (api),
  the Vue 3 admin panel (admin), and the `manguito` CLI — `init`, `dev`, `build`,
  `start`, `validate`, `migrate`, `createsuperuser`, and user management (cli).
  Ships with user documentation (README, configuration and schema-authoring
  guides) and accurate project scaffolding templates.

### Patch Changes

- Updated dependencies [e79ac5e]
  - @bobbykim/manguito-cms-core@0.1.0
  - @bobbykim/manguito-cms-db@0.1.0
  - @bobbykim/manguito-cms-api@0.1.0
  - @bobbykim/manguito-cms-admin@0.1.0
