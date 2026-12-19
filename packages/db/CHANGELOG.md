# @bobbykim/manguito-cms-db

## 0.5.1

### Patch Changes

- Updated dependencies [cf3579e]
  - @bobbykim/manguito-cms-core@0.15.0

## 0.5.0

### Minor Changes

- 40549de: The generated `media` table has a new nullable `storage_key` column, which holds the storage key the API builds each media address from.

  **Upgrade note:** run `manguito migrate` after upgrading. The migration adds the column and asks nothing. Until it runs, media uploads and deletes fail because the column doesn't exist; a failed delete removes nothing.

### Patch Changes

- d48b751: `generateMigration`, `previewMigration` and `runDevMigration` now throw `DRIZZLE_KIT_FAILED` when drizzle-kit prints an error and exits 0, as it does for a schema file that doesn't compile or throws while loading, or for a push statement the database rejects. Before, they returned as if nothing had changed. The check works with or without a terminal: drizzle-kit's stderr is now always piped and forwarded, while stdin and stdout stay inherited in a terminal so its questions still work. The `DRIZZLE_KIT_FAILED` code is exported.
- c9d50cb: Without a terminal, `generateMigration` and `previewMigration` throw `MIGRATION_NEEDS_TERMINAL` when drizzle-kit needs to ask whether a column or table was renamed, instead of returning as if no migration were needed. drizzle-kit can't ask without a terminal, and exits 0 having written nothing. The `MIGRATION_NEEDS_TERMINAL` and `PUSH_NEEDS_TERMINAL` codes are exported.

  `runDevMigration` (`drizzle-kit push`) throws `PUSH_NEEDS_TERMINAL`, leaving the database unchanged, when push needs to ask a question without a terminal: whether a column or table was renamed, or whether to drop data.

- Updated dependencies [139413d]
- Updated dependencies [40549de]
- Updated dependencies [a5348b3]
  - @bobbykim/manguito-cms-core@0.14.0

## 0.4.1

### Patch Changes

- Updated dependencies [2defd18]
- Updated dependencies [c0b8184]
  - @bobbykim/manguito-cms-core@0.13.0

## 0.4.0

### Minor Changes

- 105c361: **Breaking:** the generated `media` table no longer has a `reference_count` column. The API has derived each media item's reference count from the media columns since the count stopped being stored, so nothing read or wrote the column, and its value had gone stale. After upgrading, run `manguito migrate`: the migration drops the column, and the migration check asks you to confirm the `DROP COLUMN media.reference_count`. `manguito dev` asks once too: on a database that already has media, `drizzle-kit push` asks before dropping a column that holds data. Queries or tools of your own that read the column directly need the API's `reference_count` field instead. Rolling the API back to a version that read the stored column now fails loudly instead of treating in-use media as unused.
- d79d135: Require Node.js 24 or later. Every package's `engines.node` is now `>=24.0.0`, and projects that `npm create @bobbykim/manguito` scaffolds require Node 24 too, with `@types/node` `^24.0.0`. Node 22 leaves long-term support in April 2027.

  **Breaking:** on Node 22, npm warns that the packages don't support your Node version, and it refuses to install them if you set `engine-strict`. Upgrade to Node 24 first, ideally to 24.24.0 or later, which carries the December 9, 2026 security fixes. In an existing scaffolded project, also raise `engines.node` and `@types/node` in your `package.json`.

- 7e0b483: `created_at` and `updated_at` are now stamped in UTC whatever the database's time zone. The API's writes, the generated column defaults and the seeder use `timezone('utc', now())` instead of `now()`, which stamped the database session's local time into these `timestamp` columns, so a database set to a local zone stored its wall clock while the admin read the text as UTC. A UTC database time zone is no longer required. The generated defaults change on every table, so run `manguito migrate` after upgrading; the migration only sets new column defaults. Rows written before the upgrade are not converted.

### Patch Changes

- 9f868df: Media reference counts are now worked out from the content that holds each media file whenever media is read, instead of being stored and adjusted on every save. They no longer go wrong when a save leaves some fields untouched, overlaps another save of the same item, or fails partway, so an image an item still shows can no longer read as unused and be deleted. Counts left wrong by earlier versions correct themselves. Media embedded in public content responses carry the same count. The `reference_count` column stays in the database but is no longer read or written. `MediaRepository` no longer has `incrementReferenceCount` or `decrementReferenceCount`.

  Run `manguito migrate` before starting a version whose schema adds a type or a media field: the count reads every table and column that holds media, so until the migration runs, media reads and public reads that embed media fail.

- Updated dependencies [9f868df]
- Updated dependencies [e2c1254]
- Updated dependencies [6a96664]
- Updated dependencies [38d2727]
- Updated dependencies [e7d013a]
- Updated dependencies [d79d135]
- Updated dependencies [9183ca9]
  - @bobbykim/manguito-cms-core@0.12.0

## 0.3.2

### Patch Changes

- e349a88: Codegen quotes schema text safely (#96). An enum value holding an apostrophe, backtick, `${`, backslash or CRLF no longer breaks the generated CHECK constraint or `schema.ts`. A field label or enum option holding a line break or a double quote no longer breaks the generated admin form.
- 9729712: ES module projects get ES module type declarations. Each export pointed `import` and `require` at the same `.d.ts`, which TypeScript reads as CommonJS, so a `"type": "module"` project with `NodeNext` resolution (the `create-manguito` default) mixed drizzle-orm's CommonJS and ES module types. Passing drizzle's `sql` to the db then failed to type-check. Each export now has its own `import` and `require` types (#72).
- Updated dependencies [9729712]
  - @bobbykim/manguito-cms-core@0.11.2

## 0.3.1

### Patch Changes

- b24ace2: Foreign keys whose names pass 63 characters now get a hashed 63-character name, so the dev server's push stops re-planning them on every run (#88). An existing project's long foreign keys are renamed once, on its next dev push or in its next generated migration.

  Schemas that failed with a foreign-key `CONSTRAINT_NAME_COLLISION` because their foreign-key names differed only after character 63 (two long reference columns, or a long link table) now pass; `findConstraintNameCollisions` checks the hashed names.

  `ensureLinkConstraints` reads all link tables in one query (#89).

## 0.3.0

### Minor Changes

- 4319762: Every link table now gets a unique constraint on its (left, right) pair, so a list can no longer store the same link twice.

  - **Production:** run `manguito migrate`. It generates the constraint, together with a clean-up that removes only repeated links, keeping the lowest-order copy of each, which is the one a read already shows. `migrate` rebuilds on its own after this upgrade, with no schema edit needed.
  - **Development:** restart `manguito dev`. It removes the repeated links and adds the constraint directly, before its schema push.
  - **Known limitation:** renaming a many-to-many field or its owner type in `dev` may show push's truncate question once; its default answer, "No", is safe.
  - Schemas whose constraint names would collide in Postgres, which keeps only the first 63 characters of a name, are now refused before migration with `CONSTRAINT_NAME_COLLISION`, naming the rename that clears it, instead of failing in the migration. New exports: `findConstraintNameCollisions`, `linkUniqueName` and `ensureLinkConstraints`.
  - A type with many-to-many fields `x` and `x_unique` is now refused with `CONSTRAINT_NAME_COLLISION`: `x`'s new unique constraint would take `x_unique`'s link table name, so its migration would fail. The message names the rename.

### Patch Changes

- Updated dependencies [5dfe7e7]
  - @bobbykim/manguito-cms-core@0.11.1

## 0.2.1

### Patch Changes

- Updated dependencies [9793dd5]
  - @bobbykim/manguito-cms-core@0.11.0

## 0.2.0

### Minor Changes

- 392f23a: Adds `previewMigration(configPath, migrationsFolder)`, which returns the migration `generateMigration` would write (each file's name and SQL) without writing it. drizzle-kit generates into a temporary copy of the migrations folder, through a temporary config that imports the real one and changes only `out`, so the real folder is never written to, even if the preview fails or is interrupted. Adds `scanMigrationSql`, the destructive-operation scan over SQL already in hand; `scanMigrationFiles` now uses it.

## 0.1.10

### Patch Changes

- Updated dependencies [7f0bfc6]
  - @bobbykim/manguito-cms-core@0.10.0

## 0.1.9

### Patch Changes

- Updated dependencies [c8a3423]
  - @bobbykim/manguito-cms-core@0.9.0

## 0.1.8

### Patch Changes

- ccd816a: Schema codegen now creates the link table for a many-to-many field on a taxonomy type, not only on a content type. Before, such a field had no table, so its links were never stored. After upgrading, run `manguito migrate` to create the missing tables; the migration only adds tables.
- Updated dependencies [ccd816a]
  - @bobbykim/manguito-cms-core@0.8.0

## 0.1.7

### Patch Changes

- Updated dependencies [ae39108]
  - @bobbykim/manguito-cms-core@0.7.0

## 0.1.6

### Patch Changes

- Updated dependencies [0241b2b]
  - @bobbykim/manguito-cms-core@0.6.0

## 0.1.5

### Patch Changes

- Updated dependencies [4f79f93]
  - @bobbykim/manguito-cms-core@0.5.0

## 0.1.4

### Patch Changes

- 7a0036e: Close a hole the declarative version model (`core`, previous release) left open: a field marked `removed: true` (a tombstone) is column-backed — its column is retained for older live versions — so every place that filtered on "does this field have a column" was treating it as an ordinary, currently-exposed field.

  **api:** `createFieldKeyMap` now excludes tombstones from the label/column map, and — because `remap` lets an unmapped key pass through unchanged — also actively drops a tombstone's name and column from both directions, so a retained column can no longer be read from a request body or served in a response under its raw column name. The collision check that guards against a label reusing another field's column still runs against the full, tombstone-inclusive map, so a live field colliding with a tombstoned column still fails fast at startup instead of silently losing its column. `GET /admin/api/schema` — the admin panel's only path to schema data — now omits tombstones from every content, taxonomy and paragraph type's `fields`.

  **admin:** `generateFormComponent` (build-time form codegen, run from the CLI directly off parsed schemas) no longer generates an input for a tombstone.

  **db:** no behavior change — `generateFieldColumn` already emitted a tombstone's column correctly (nullable, since an older live version still reads it). Added a regression test pinning that, so a future change can't silently start dropping it.

- Updated dependencies [7a0036e]
  - @bobbykim/manguito-cms-core@0.4.0

## 0.1.3

### Patch Changes

- Updated dependencies [cf9e77a]
  - @bobbykim/manguito-cms-core@0.3.0

## 0.1.2

### Patch Changes

- Updated dependencies [bec08d5]
  - @bobbykim/manguito-cms-core@0.2.0

## 0.1.1

### Patch Changes

- 47e5bd6: Fix `npx @bobbykim/manguito-cms-cli` failing with "Cannot find module 'typescript'". The CLI uses `tsup`/`vite` at runtime to build user projects, but `typescript` (required by `tsup`) was only a devDependency, so it was missing from installs. `typescript` is now a runtime dependency, and the duplicated `tsup` devDependency was removed.

  Fix `manguito init` generating an invalid `manguito.config.ts`. The chosen storage adapter was interpolated as a bare word (`storage: local,` — an undefined identifier) instead of a factory call. The scaffolder now emits the correct `createLocalAdapter()` / `createS3Adapter()` / `createCloudinaryAdapter()` call, imports only the chosen adapter, and writes the matching storage variables into `.env.example`.

  Scaffolded projects now include `@types/node` and set `types: ["node"]` in `tsconfig.json`, so `manguito.config.ts` (which reads `process.env`) typechecks cleanly out of the box.

  Also add `homepage`, `repository`, `license` (MIT), and `author` metadata to all packages.

- Updated dependencies [47e5bd6]
  - @bobbykim/manguito-cms-core@0.1.1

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
