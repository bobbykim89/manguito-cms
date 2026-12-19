# @bobbykim/manguito-cms-core

## 0.15.0

### Minor Changes

- cf3579e: `MediaValue`, the type programmatic resolvers read media fields as, no longer has `reference_count`. It matches the media object public reads embed, which no longer carries the count. A resolver that reads `.reference_count` now gets a type error; at runtime the value was never present over GraphQL, and is now absent everywhere.

## 0.14.0

### Minor Changes

- 139413d: Adds the `INVALID_FILTER_VALUE` error code, for a list filter whose value doesn't fit its field's type.
- 40549de: `StorageAdapter` gains an optional `keyFromUrl(url)`, which returns the storage key inside an address the adapter produced, or `null`. `CreateMediaInput` gains an optional `storage_key`. Both support media addresses being built from storage keys when media is read.

### Patch Changes

- a5348b3: The `VERSION_COLUMN_MISSING` message for a deleted type now says "newest created version" instead of "newest cut version", matching `manguito version:create`.

## 0.13.0

### Minor Changes

- 2defd18: `programmaticField` accepts `returns` (a zod schema) and `batch` options, and core re-exports `z`.

  `ProgrammaticFieldDefinition.resolve` is now optional, because a batch-only field has no per-item resolver. Code that calls `def.resolve(...)` directly must handle `undefined`.

- c0b8184: `programmaticField` types `ctx` from the schemas. Core exports an empty `ManguitoSchemas` interface that a generated declaration file augments with each schema's record, programmatic field names and matchable field names. Once it has entries, `schema` must be a known schema, `field` one of its programmatic fields, `ctx.get(name)` returns that field's type, and `batch.fetch`, `batch.map` and `batch.match.field` are typed the same way. While the interface is empty, every type is unchanged, except that `programmaticField`'s type parameters are now `<N, S>`: a call with explicit type arguments, such as `programmaticField<typeof schema>(…)`, no longer compiles. Drop the type arguments; inference covers them.

  `ResolverContext`, `BatchRecord` and `Resolver` take an optional record type parameter, and `BatchOptions` and `ProgrammaticFieldOptions` an optional schema name; their defaults are the previous types.

  New exports: `ManguitoSchemas`, `MediaValue` (a resolved media field as a resolver reads it, matching the public API's media object) and `matchableFieldNames` (the field names a batch `match.field` may name).

## 0.12.0

### Minor Changes

- 9f868df: Media reference counts are now worked out from the content that holds each media file whenever media is read, instead of being stored and adjusted on every save. They no longer go wrong when a save leaves some fields untouched, overlaps another save of the same item, or fails partway, so an image an item still shows can no longer read as unused and be deleted. Counts left wrong by earlier versions correct themselves. Media embedded in public content responses carry the same count. The `reference_count` column stays in the database but is no longer read or written. `MediaRepository` no longer has `incrementReferenceCount` or `decrementReferenceCount`.

  Run `manguito migrate` before starting a version whose schema adds a type or a media field: the count reads every table and column that holds media, so until the migration runs, media reads and public reads that embed media fail.

- e2c1254: Drop `api.collection_path` and `api.item_path` from the parsed schema (#101). The paths they held matched none of the routes the api serves, and nothing read them. A parsed taxonomy no longer has an `api` key, and the `TaxonomyApiMeta` type is gone; a content type's `api` keeps `default_base_path` and `http_methods`.

  **Breaking:** code that read either field from a parsed schema or the schema registry gets `undefined`. Build paths from the api's routes instead: a content type is served at `<prefix>/<default_base_path>`, with `/:slug` for each item of a collection, and a taxonomy at `<prefix>/taxonomy/<machine name>` (for example `/api/taxonomy/taxonomy--tag`), with `/:id` for each term.

- 38d2727: Creating or editing a user through the API now refuses a malformed email with `422 VALIDATION_ERROR`, as `manguito createsuperuser` and `manguito dev` already did. A user whose stored email predates the check can still be edited while their email is sent back unchanged. Core exports `isValidEmail`, the one format check the API and the CLI now share.
- e7d013a: **Breaking:** every media field's foreign key (`image`, `video`, `file`) is now `ON DELETE RESTRICT`; it was `SET NULL`. Run `manguito migrate` to apply it. The database now refuses to delete media that content still holds. Before, a save that added an image just after the media delete route's in-use check lost the image when the delete went through, and a required media field turned the same race into a 500. `DELETE /admin/api/media/:id` answers 409 `MEDIA_IN_USE` in that case too. Media held only by paragraph rows no item reaches (their item is gone, or their field was removed from the type) is still deleted: the delete clears it from those rows, as `SET NULL` did, or removes a row whose required media column holds it. The route now removes the media row before its file in storage, so a refused delete keeps the file. If storage then fails to remove the file, the delete still succeeds and the leftover file is logged; the route no longer answers 502 `STORAGE_ERROR`.
- d79d135: Require Node.js 24 or later. Every package's `engines.node` is now `>=24.0.0`, and projects that `npm create @bobbykim/manguito` scaffolds require Node 24 too, with `@types/node` `^24.0.0`. Node 22 leaves long-term support in April 2027.

  **Breaking:** on Node 22, npm warns that the packages don't support your Node version, and it refuses to install them if you set `engine-strict`. Upgrade to Node 24 first, ideally to 24.24.0 or later, which carries the December 9, 2026 security fixes. In an existing scaffolded project, also raise `engines.node` and `@types/node` in your `package.json`.

- 9183ca9: `manguito createsuperuser`, the first-run admin prompt in `manguito dev`, and `manguito users promote` / `demote` now trim and lowercase the email, as the API does. A superuser created as `Admin@Example.com` used to be stored as typed: they couldn't log in, and the API's duplicate-email check didn't catch them. Core exports `normalizeEmail`, the one rule the API and the CLI now share.

  Login, the CLI's user lookups and `createsuperuser`'s duplicate check now match stored emails case-insensitively, so a superuser an older CLI stored as typed can log in and is still found. The first-run admin prompt in `manguito dev` now checks the email's format and refuses one another user already has, as `createsuperuser` does, instead of crashing on the database's unique constraint.

### Patch Changes

- 6a96664: Creating a user with an email another user already has, or changing a user's email to one, now answers `409 EMAIL_CONFLICT` instead of `500 INTERNAL_ERROR`. The API lowercases emails before storing them, so an email that differs only in letter case from one the API stored conflicts too. Core's `ErrorCode` gains `EMAIL_CONFLICT`, and the admin OpenAPI document lists it on `POST /admin/api/users` and `PATCH /admin/api/users/{id}`.

## 0.11.2

### Patch Changes

- 9729712: ES module projects get ES module type declarations. Each export pointed `import` and `require` at the same `.d.ts`, which TypeScript reads as CommonJS, so a `"type": "module"` project with `NodeNext` resolution (the `create-manguito` default) mixed drizzle-orm's CommonJS and ES module types. Passing drizzle's `sql` to the db then failed to type-check. Each export now has its own `import` and `require` types (#72).

## 0.11.1

### Patch Changes

- 5dfe7e7: Adds the `CONSTRAINT_NAME_COLLISION` parse error code, reported by the db package's constraint-name check.

## 0.11.0

### Minor Changes

- 9793dd5: `validateCrossReferences` refuses two schema types or many-to-many fields that would get the same database table, with the new `TABLE_NAME_COLLISION` error code. A link table is `junction_<type's table>_<field>`, so field `x_y` on `taxonomy--tag` and field `y` on `taxonomy--tag_x` got the same one. Postgres also keeps only the first 63 characters of a name, so two long names that differ only after that became one table. Such a schema used to fail later and obscurely: generated code declared the table twice, or the migration was refused with "relation already exists". The message now names both, and says which name to shorten and to what length.

  `DUPLICATE_COLUMN` also covers two field names in one type that differ only after their first 63 characters, which Postgres would make one column.

## 0.10.0

### Minor Changes

- 7f0bfc6: Every `many-to-many` reference's link table now has an `order` column (`junction.order_column` is `true`), so a list can keep the order it was saved in. Run `manguito migrate` before deploying: it adds the column to each existing link table, a non-destructive change.

## 0.9.0

### Minor Changes

- c8a3423: A paragraph type can no longer declare a `many-to-many` reference: `validateCrossReferences` refuses it with the new `UNSUPPORTED_RELATION` error code. Such a field was accepted before, but nothing stored its links (#65). Use `"rel": "one-to-one"`, or move the field to the content or taxonomy type the paragraph appears in. Version snapshots that hold one still load. The `one-to-many` deprecation warning on a paragraph type now suggests only `one-to-one`.

## 0.8.0

### Minor Changes

- ccd816a: Taxonomy types now list their many-to-many link tables in `db.junction_tables`, as content types do. `TaxonomyDbMeta` gains the required `junction_tables` field, so code that builds a parsed taxonomy type by hand must add it (an empty array when the type has no many-to-many fields).

## 0.7.0

### Minor Changes

- ae39108: Add `relationCardinality`, the single rule for whether a relation field holds one item or a list, also published browser-safe as `@bobbykim/manguito-cms-core/cardinality`. Add `findSchemaDeprecations`; `one-to-many` on a reference is now deprecated (it holds one item, like `one-to-one`).

  **Breaking:** a required single reference's foreign key is now `ON DELETE RESTRICT` (it was `SET NULL`, which Postgres could never honour on a `NOT NULL` column). Run `manguito migrate` to apply it.

## 0.6.0

### Minor Changes

- 0241b2b: Serve every live schema version over GraphQL.

  Each live version gets its own schema at `/graphql/<version>`, built from that
  version's projection: field names come from the labels that version exposes,
  nullability from its own requiredness, and a field renamed or removed since
  carries `@deprecated` naming what replaced it. `/graphql` still floats to the
  current version — it is not a new route — but it is not byte-identical to
  its pre-versioning behavior either: the two bug fixes below (tombstoned
  fields, the sort enum) apply to it too. A project that has never cut a
  version still gets `/graphql/v1` alongside `/graphql` — both serve the same,
  single live version — the same way the REST surface already aliases an
  unversioned project onto `v1`. **Re-run `manguito build` after upgrading** so
  the baked version model carries the new `required` field.

  `VersionProjection` gains `required` so each version states its own
  nullability. Borrowing the current schema's flag would emit a non-null GraphQL
  type over rows holding nulls and null out the whole parent object.

  Also fixes two bugs on the GraphQL surface: tombstoned fields (`removed: true`)
  were built into the schema and served their retained data, and the sort enum
  offered `title` on types that have no field with that label — the field is
  now excluded from the sort enum instead, so an attempt to sort by it is
  rejected as an invalid sort field (masked by GraphQL's error handling as a
  200 with an `INTERNAL_SERVER_ERROR`), rather than reaching SQL at all.

  Two further fixes, both user-visible: a renamed media or reference field's
  resolved object was discarded from the record handed to a programmatic
  resolver on an older live version, so `ctx.get(...)` saw nothing where REST
  presents a resolved object; and the field-key map's collision check falsely
  rejected a field renamed back onto its own column's name while an intermediate
  version was still live, making `createCmsApp` throw at startup for every
  version at once.

## 0.5.0

### Minor Changes

- 4f79f93: Add the schema version lifecycle to the CLI: `version:diff` shows what cutting would freeze, `version:cut` freezes the working schema as a new version after confirmation, and `version:retire <version>` stops serving a cut version.

  Core gains two exports the commands need: `describeSchemaChange`, a pure classification of the difference between two schema versions keyed by column (so a rename reads as a rename, not as a delete plus an add), and `loadVersionSnapshots`, extracted from what `loadVersionModel` already did internally so a caller can reach a snapshot's registry.

  `version:retire` refuses to retire the highest-numbered snapshot: `current` is derived as highest + 1, so retiring it would renumber the working schema onto an already-published version number, and a consumer pinned to it would silently receive a different contract. Cutting first makes it retirable.

## 0.4.0

### Minor Changes

- 7a0036e: Replace the rename-history version model with three optional, declarative keys on a field: `column` (its storage column, defaulting to `name`), `removed: true` (a tombstone — the column is retained for older live versions but the current version no longer exposes it), and `fallback` (the value served for rows created after a removal). A field's storage identity is now **stated**, not derived by folding a chain of renames, so retiring an old version no longer risks deleting the rename that resolves a column, and a chain/shift/swap can no longer be confused with one another.

  This removes `pending.json`, `history.json`, the fold, rename windows, `after` tags, and the `drops` mechanism, along with their types (`PendingChanges`, `VersionHistory`) and error codes (`AMBIGUOUS_RENAME`, `RENAME_CHAIN_BROKEN`, `VERSION_MODEL_INCONSISTENT`, `VERSION_RETENTION_UNSUPPORTED`). `ParseErrorCode` gains `DUPLICATE_COLUMN`, `TOMBSTONE_REQUIRED`, `FALLBACK_WITHOUT_TOMBSTONE`, `VERSION_COLUMN_MISSING` and `ORPHANED_TOMBSTONE` in their place — the completeness check they enforce (every column a live version's projection exposes must exist in the union) is structurally stronger than the heuristic it replaces, since it checks a presence rather than interpreting an absence.

  A tombstone is column-backed (its `db_column` is present, forced `nullable: true`) but excluded from the current version's exposure — every existing schema keeps working unchanged, since all three keys are optional and `column` defaults to `name`. See `docs/superpowers/specs/2026-09-02-declarative-version-model-design.md`.

## 0.3.0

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

## 0.2.0

### Minor Changes

- bec08d5: Add programmatic fields: schema fields whose value is computed at read time by a TypeScript resolver, with no database column.

  Declare a field with `"type": "programmatic"` and bind a resolver in `src/programmatic/` via `programmaticField({ schema, field }, (ctx) => ...)`. Resolvers read same-record data through `ctx.get()` / `ctx.record` and run when an item is read through the public API. Options include opt-in per-field TTL caching (`cache.ttl`), list-endpoint opt-in (`on_list`), a static `fallback`, and a per-resolver `timeout`; a failing or timed-out resolver degrades to its fallback at HTTP 200 rather than failing the response. Bindings are validated at startup, and the field renders as a read-only placeholder in the admin. Supported on content and taxonomy types. See `docs/programmatic-fields.md`.

## 0.1.1

### Patch Changes

- 47e5bd6: Fix `npx @bobbykim/manguito-cms-cli` failing with "Cannot find module 'typescript'". The CLI uses `tsup`/`vite` at runtime to build user projects, but `typescript` (required by `tsup`) was only a devDependency, so it was missing from installs. `typescript` is now a runtime dependency, and the duplicated `tsup` devDependency was removed.

  Fix `manguito init` generating an invalid `manguito.config.ts`. The chosen storage adapter was interpolated as a bare word (`storage: local,` — an undefined identifier) instead of a factory call. The scaffolder now emits the correct `createLocalAdapter()` / `createS3Adapter()` / `createCloudinaryAdapter()` call, imports only the chosen adapter, and writes the matching storage variables into `.env.example`.

  Scaffolded projects now include `@types/node` and set `types: ["node"]` in `tsconfig.json`, so `manguito.config.ts` (which reads `process.env`) typechecks cleanly out of the box.

  Also add `homepage`, `repository`, `license` (MIT), and `author` metadata to all packages.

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
