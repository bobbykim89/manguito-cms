# Media Public URL Setting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Storage adapters take an optional `public_url`, and every media address the API returns is built on read from a saved storage key, so changing the domain moves every item at once.

**Architecture:** Three layers, in order.
- **Adapters** get `public_url` and `keyFromUrl`.
- **The `media` table** gets a nullable `storage_key` column.
- **A new `createMediaUrlResolver` in `packages/api/src/media-url.ts`** turns a stored row into its response form. Both SQL sites that read media go through it: the media repository, and the media branch of `resolveRelationField`, which REST content reads and GraphQL's loaders share.

**Tech Stack:** TypeScript strict, Hono, drizzle-orm (raw `sql`), graphql-js + graphql-yoga, Vitest 4.

**Spec:** [docs/superpowers/specs/2026-12-16-media-public-url-design.md](../specs/2026-12-16-media-public-url-design.md)

## Global Constraints

- The validation message format, verbatim from the spec: `createS3Adapter: public_url must be an absolute http(s) URL without a query or fragment, such as https://cdn.example.com — got 'cdn.example.com'`. The other factories swap in their own name (`createCloudinaryAdapter`, `createLocalAdapter`). The message suggests a fix, so a test proves the suggested form is accepted (AGENTS.md).
- Validation is a fatal setup error, thrown by the factory (ADR 0001).
- Address forms, from the spec's table:
  - S3: `<public_url>/<key>`.
  - Cloudinary: `<public_url>/<resource_type>/upload/<key>`.
  - Local: `<public_url>/uploads/<key>`.
  - Without `public_url`, every adapter's `getUrl` is byte-identical to today's.
- The column: `storage_key: s.varchar('storage_key', { length: 1024 })`, nullable. `url` stays `NOT NULL` and is still written at upload.
- `MediaItem`'s response shape doesn't change, and `storage_key` never appears in any response.
- Layer boundaries: core imports nothing from api or db. The new `StorageAdapter.keyFromUrl` and `CreateMediaInput.storage_key` are type-only additions to core.
- api tests run as `cd packages/api && npx dotenv -e ../../.env.test -- vitest run <file>`.
- After any core change, run `pnpm --filter @bobbykim/manguito-cms-core build` before api tests or typecheck: the api resolves core via its dist.
- After any db change, run `pnpm --filter @bobbykim/manguito-cms-db build`.
- The gates per task: the task's tests, `pnpm typecheck`, `pnpm lint`. Check exit codes, not just the tail of the output. At the end, run all of them: `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`.
- Every test carries a `// MUTATION:` comment naming the wrong implementation it rejects, and is watched failing under that mutation (PLAN-QUALITY rule 1).

## Review Focus

1. **A `public_url` with a path and a trailing slash** (`https://cdn.example.com/assets/`). Expected: `getUrl` gives `https://cdn.example.com/assets/<key>`, and `keyFromUrl` reverses it. Pinned in Task 1.
2. **A legacy local row whose stored address is not the adapter's default form**, such as `http://localhost/uploads/<key>` (no port). Fixtures in `media-reference-count.integration.test.ts` insert exactly this form. Expected: `keyFromUrl` returns `null`, the stored address is served, and delete keeps the row delete at 200 and logs. Task 4 updates the `mediaWithFile` helper so the tests that need the file removed use a real address, and pins the `null` case.
3. **A media row whose `storage_key` is set but whose `url` is from a different provider.** Expected: the key wins, because `storage_key` is authoritative. Pinned in Task 3.
4. **A media field embedded in content, read over GraphQL and over REST.** Expected: both return the same `public_url` address. Pinned in Task 5.
5. **Cloudinary `keyFromUrl` given another cloud's address.** Expected: `null`. Pinned in Task 1.

---

### Task 1: `public_url` and `keyFromUrl` on the adapters

**Files:**
- Modify: `packages/core/src/config/types.ts` (the `StorageAdapter` interface)
- Modify: `packages/api/src/storage/adapters/s3.ts`, `cloudinary.ts`, `local.ts`
- Test: `packages/api/src/storage/adapters/__tests__/public-url.test.ts` (new)

**Interfaces:**
- Produces:
  - `StorageAdapter.keyFromUrl?(url: string): string | null` (core).
  - `public_url?: string` on `S3AdapterOptions`, `CloudinaryAdapterOptions` and `LocalAdapterOptions`.
  - All three built-in adapters implement `keyFromUrl`.

- [ ] **Step 1: Write the failing tests** in `public-url.test.ts`. Use `describe` per adapter. Each `it` carries its `// MUTATION:` line.
  - S3, `getUrl`:
    - `createS3Adapter({ bucket: 'b', region: 'us-west-2' }).getUrl('p/image/u.png')` → `'https://b.s3.us-west-2.amazonaws.com/p/image/u.png'`. Mutation: the default form changed.
    - With `public_url: 'https://cdn.example.com/assets/'` → `'https://cdn.example.com/assets/p/image/u.png'`. Mutation: `getUrl` ignores `public_url`, or the trailing slash isn't dropped.
  - S3, `keyFromUrl`:
    - Reverses both forms: the default address → `'p/image/u.png'`; with `public_url` set, `'https://cdn.example.com/assets/p/image/u.png'` → `'p/image/u.png'`, and the default address still reverses too.
    - Returns `null` for `https://other.s3.us-west-2.amazonaws.com/p/image/u.png`, `https://b.s3.eu-west-1.amazonaws.com/x.png`, `'uploads/relative.png'` and `'https://cdn.example.com/elsewhere.png'` when `public_url` is `https://cdn.example.com/assets`. Mutation: a host-agnostic pathname strip.
  - Cloudinary, with `cloud_name: 'demo'`:
    - `getUrl('f/video/u.mp4')` → `'https://res.cloudinary.com/demo/video/upload/f/video/u.mp4'`.
    - With `public_url: 'https://media.example.com'` → `'https://media.example.com/video/upload/f/video/u.mp4'`.
    - `keyFromUrl` reverses both.
    - It returns `null` for `https://res.cloudinary.com/other/image/upload/x.png`. Mutation: the cloud-name check is skipped.
  - Local:
    - `getUrl('image/u.png')` → `'http://localhost:3000/uploads/image/u.png'`.
    - With `public_url: 'https://cms.example.com'` → `'https://cms.example.com/uploads/image/u.png'`. Mutation: `/uploads` not appended.
    - `keyFromUrl` reverses both.
    - It returns `null` for `'http://localhost/uploads/image/u.png'`.
  - Validation, for each of the three factories:
    - `public_url: 'cdn.example.com'` throws a message matching the Global Constraints format exactly. Use `toThrow(<the exact string>)` with the factory's name.
    - `'https://cdn.example.com?x=1'` and `'https://cdn.example.com#f'` throw.
    - `'ftp://cdn.example.com'` throws.
    - The suggested form `'https://cdn.example.com'` does not throw. Mutation: the message suggests a form the validator rejects.

- [ ] **Step 2: Run and watch them fail**
  Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/storage/adapters/__tests__/public-url.test.ts`
  Expected: FAIL. The `public_url` cases fail and `keyFromUrl is not a function`. The default-form `getUrl` cases pass.

- [ ] **Step 3: Implement**
  - Core: add `keyFromUrl?(url: string): string | null` to `StorageAdapter`, with the spec's doc comment. Extend it: also reverses the adapter's current `public_url` form.
  - Then run `pnpm --filter @bobbykim/manguito-cms-core build`.
  - Validation and normalisation live once, in `packages/api/src/storage/public-url.ts`, as `normalizePublicUrl(factory: string, value: string | undefined): string | undefined`. All three adapters import it, so the message format lives in one place. It returns the value with one trailing slash dropped, or `undefined` when `value` is undefined.
  - `keyFromUrl` matches by string prefix on the exact base: default base + `/` and `public_url` + `/`. It returns the remainder, or `null` when the remainder is empty.

- [ ] **Step 4: Run to verify they pass, then verify red under each mutation named in Step 1.** Same command. Expected: PASS. Check that the existing `upload-origins.test.ts` and `local-stat.test.ts` still pass.

- [ ] **Step 5: Gates.** Run `pnpm typecheck` and `pnpm lint`. Expected: exit 0.

- [ ] **Step 6: Commit**
  ```bash
  git add packages/core/src/config/types.ts packages/api/src/storage
  git commit -m "feat(api): public_url and keyFromUrl on the storage adapters"
  ```

### Task 2: The `storage_key` column

**Files:**
- Modify: `packages/db/src/codegen/index.ts` (`SYSTEM_TABLES_SECTION`, plus the comment above it)
- Modify: `packages/core/src/types.ts` (`CreateMediaInput` gains `storage_key?: string`)
- Test: `packages/db/src/codegen/__tests__/generateSchemaFile.test.ts`, and its snapshot

**Interfaces:**
- Produces: the generated `media` table has `storage_key: s.varchar('storage_key', { length: 1024 }),` directly after the `url` line, and `CreateMediaInput.storage_key?: string`.

- [ ] **Step 1: Write the failing test.** In `describe('generateSchemaFile — system tables')`, add `it('gives the media table a nullable storage_key column')`. It asserts the output contains `"storage_key: s.varchar('storage_key', { length: 1024 }),"`, and that the matched line has no `.notNull()`. Mutation: the column is omitted, or made NOT NULL.
- [ ] **Step 2: Run and watch it fail.** Run: `cd packages/db && npx dotenv -e ../../.env.test -- vitest run src/codegen/__tests__/generateSchemaFile.test.ts`. Expected: the new test fails.
- [ ] **Step 3: Implement.**
  - Add the line to `SYSTEM_TABLES_SECTION`.
  - Extend the comment above it with one sentence: `storage_key` holds the adapter key the API builds each media address from (ADR api/0016).
  - Add `storage_key?: string` to `CreateMediaInput`.
- [ ] **Step 4: Run to verify it passes,** updating the snapshot with `-u` only for the media-table hunk. Read the snapshot diff: the only change should be the one added line. Then build core and db.
- [ ] **Step 5: Gates.** Run `pnpm typecheck` and `pnpm lint`. Expected: exit 0.
- [ ] **Step 6: Commit.** `feat(db): add a nullable storage_key column to the media table`

### Task 3: `createMediaUrlResolver`

**Files:**
- Create: `packages/api/src/media-url.ts`
- Test: `packages/api/src/__tests__/media-url.test.ts` (new)

**Interfaces:**
- Produces:
  ```ts
  export type MediaUrlResolver = {
    keyOf(row: { url: string; storage_key?: string | null }): string | null
    present<T extends { url: string; storage_key?: string | null }>(row: T): Omit<T, 'storage_key'>
  }
  export function createMediaUrlResolver(storage: StorageAdapter): MediaUrlResolver
  ```

- [ ] **Step 1: Write the failing tests.** Use a real `createS3Adapter({ bucket: 'b', region: 'r', public_url: 'https://cdn.example.com' })`.
  - `keyOf({ url: <anything>, storage_key: 'k/a.png' })` → `'k/a.png'`. Use a different provider's address for `url`, per Review Focus 3. Mutation: `url` is preferred over `storage_key`.
  - `keyOf({ url: 'https://b.s3.r.amazonaws.com/k/a.png', storage_key: null })` → `'k/a.png'`. Mutation: there's no `keyFromUrl` fallback.
  - `keyOf({ url: 'uploads/relative.png' })` → `null`.
  - `present({ id: '1', url: 'https://b.s3.r.amazonaws.com/k/a.png', storage_key: 'k/a.png' })` → equals `{ id: '1', url: 'https://cdn.example.com/k/a.png' }`. Use `toEqual`, which also proves `storage_key` is absent. Mutations: the stored `url` is returned, or `storage_key` is kept.
  - `present` on a row with no recoverable key returns the stored `url` unchanged and no `storage_key` key at all. Assert `'storage_key' in result` is `false`.
  - An adapter without `keyFromUrl`, built as `{ ...createLocalAdapter(), keyFromUrl: undefined }`, gives `keyOf` = `null` when `storage_key` is null.
- [ ] **Step 2: Run and watch them fail.** The module doesn't exist yet.
- [ ] **Step 3: Implement** `createMediaUrlResolver`. `present` copies the row without `storage_key` and overwrites `url` when `keyOf` gives a key.
- [ ] **Step 4: Run to verify they pass,** then verify red under each mutation.
- [ ] **Step 5: Gates.** Run `pnpm typecheck` and `pnpm lint`.
- [ ] **Step 6: Commit.** `feat(api): build media addresses from storage keys`

### Task 4: Media repository and admin media routes

**Files:**
- Modify: `packages/api/src/repositories/media.ts`, `packages/api/src/routes/admin/media.ts`, `packages/api/src/routes/media.ts` (only the parameter type), `packages/api/src/app.ts` (the `createMediaRepository` call), `packages/api/src/storage/adapters/local.ts` (the `uploads/` strip in `delete` and `stat`)
- Modify (tests):
  - `packages/api/src/__tests__/media-reference-count.integration.test.ts`: the `mediaWithFile` helper, and its `createMediaRepository(conn, fx.registry)` calls.
  - Any other test calling `createMediaRepository(`. Grep for them.
- Test: `packages/api/src/__tests__/media-public-url.integration.test.ts` (new)

**Interfaces:**
- Consumes: `createMediaUrlResolver` (Task 3), and `CreateMediaInput.storage_key` (Task 2).
- Produces:
  ```ts
  export type ApiMediaRepository = MediaRepository & {
    /** keyOf for the stored row; null when the row is missing or gives no key. */
    storageKeyOf(id: string): Promise<string | null>
  }
  export function createMediaRepository(db: DrizzlePostgresInstance, registry: SchemaRegistry, storage: StorageAdapter): ApiMediaRepository
  ```
  Every row from `findMany`, `findOne`, `create` and `update` goes through `present`. `registerAdminMediaRoutes` takes `ApiMediaRepository`.

- [ ] **Step 1: Write the failing integration tests** in `media-public-url.integration.test.ts`.
  - Setup: build the app with `createCmsApp({ storage: createLocalAdapter({ upload_dir: <tmp dir>, public_url: 'https://cdn.example.com/assets' }), registry: testParsedSchema, db })`, following `createTestApp`. Make admin requests through `authenticatedRequest` from `@bobbykim/manguito-cms-test-utils`, after `seedRoleUsers(db)`. Clean up the media rows the file creates in `afterAll`.
  - `it('returns the public_url address from the upload and saves the key')`:
    - POST `/admin/api/media/image` with a small png.
    - The response `data.url` starts with `'https://cdn.example.com/assets/uploads/image/'`.
    - `'storage_key' in data` is `false`.
    - `SELECT storage_key, url FROM media WHERE id = …` gives a `storage_key` matching `/^image\/[0-9a-f-]{36}\.png$/`, and a `url` equal to the response `url`.
    - Mutations: `create` doesn't write `storage_key`; the response leaks it.
  - `it('builds a legacy row's address from its stored default-form url')`:
    - Insert `('image', 'http://localhost:3000/uploads/image/legacy.png', 'image/png', 1)` with no `storage_key`.
    - GET `/admin/api/media/<id>` → `data.url === 'https://cdn.example.com/assets/uploads/image/legacy.png'`.
    - Public GET `/api/media/<id>` gives the same.
    - Mutation: `findOne` skips `present`.
  - `it('lists media with built addresses')`: GET `/admin/api/media?per_page=100` contains the legacy row with the built `url`, and no row has `storage_key`. Mutation: `findMany` skips `present`.
  - `it('updates alt and returns the built address')`: PATCH `{ alt: 'x' }` returns the built `url`. Mutation: `update` skips `present`.
  - `it('deletes the file by its saved key under a public_url with a path')`:
    - Upload through the API.
    - The file exists at `<tmp>/<storage_key>`.
    - DELETE → 200, and the file is gone.
    - Mutation: delete unpacks `item.url`'s pathname. That yields `assets/uploads/image/…`, so the file stays.
  - `it('keeps the delete when the stored url gives no key')`:
    - Insert `url: 'http://localhost/uploads/image/x.png'` with no key.
    - DELETE → 200, and the row is gone.
    - Spy on `console.error`: it was called with a message containing that url.
    - This is Review Focus 2.
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement.**
  - **Repository:**
    - `createMediaRepository` gains `storage`.
    - It builds the resolver and presents every returned row (after `withCounts`).
    - `storageKeyOf` selects `url, storage_key` by id and returns `keyOf`.
  - **Routes:**
    - `handleDirectUpload` and the confirm handler pass `storage_key: <key>` to `mediaRepo.create`.
    - The delete handler calls `mediaRepo.storageKeyOf(id)` before `mediaRepo.delete(id)`, then runs `storage.delete(key)` when a key exists.
    - On `null`, it logs `console.error` with the stored url. That needs the item the handler already loads with `findOne`. Keep the presented `url` in the message.
    - Delete the pathname-unpacking block and its comment.
  - **`app.ts`:** pass `storage` to `createMediaRepository`.
  - **`local.ts`:**
    - Grep for callers of `delete` and `stat` that could pass an `uploads/`-prefixed key: `storage.delete(`, `storage.stat(`, `.stat?.(`.
    - If there are none outside tests, remove the strip in both methods. Otherwise keep it and ledger a ruling.
  - **The `mediaWithFile` helper in `media-reference-count.integration.test.ts`:**
    - Insert `storage_key: key` alongside the existing url.
    - The url form there (`http://localhost/uploads/…`) isn't one the adapter produced, so without the key the file is never deleted.
    - Update that file's `createMediaRepository(conn, fx.registry)` calls to pass `createLocalAdapter({ upload_dir: dir })`.
- [ ] **Step 4: Run** the new file, `media-reference-count.integration.test.ts`, `admin.integration.test.ts` and `media-usage.integration.test.ts`. Expected: PASS. Verify red under each mutation.
- [ ] **Step 5: Gates.** Run `pnpm typecheck` and `pnpm lint`.
- [ ] **Step 6: Commit.** `feat(api): save media storage keys and build addresses on read`

### Task 5: Embedded media over REST and GraphQL

**Files:**
- Modify: `packages/api/src/relations.ts` (`resolveRelationField`)
- Modify: `packages/api/src/repositories/content.ts` (the options type and the two `resolveRelationField` calls)
- Modify: `packages/api/src/graphql/dataloaders.ts` (`createRelationLoaders`)
- Modify: `packages/api/src/graphql/handler.ts` (`createGraphQLHandler`)
- Modify: `packages/api/src/app.ts` (`makeRepo`, and the `createGraphQLHandler` call)
- Modify (tests): every test call site of these four functions. Find them with `command grep -rnE "createGraphQLHandler\(|createRelationLoaders\(|resolveRelationField\(|createDrizzleContentRepository\(" packages/api/src --include=*.test.ts`. They are in `relations.test.ts`, `content.test.ts`, `dataloaders.test.ts`, `handler.test.ts`, `programmatic.test.ts`, `column-identity.integration.test.ts`, `field-divergence.integration.test.ts`, `public.integration.test.ts`, `relations.read.integration.test.ts`, `system-timestamps.integration.test.ts` and `media-reference-count.integration.test.ts`.
- Test: append to `packages/api/src/__tests__/media-public-url.integration.test.ts`

**Interfaces:**
- Consumes: `MediaUrlResolver` and `createMediaUrlResolver` (Task 3).
- Produces:
  ```ts
  // relations.ts
  export type MediaRead = { urls: MediaUrlResolver; counter?: MediaReferenceCounter }
  export async function resolveRelationField(db, rows, fieldName, rel, cache, media: MediaRead, publishedOnly = false): Promise<void>
  // content.ts options: `mediaCounter?` is replaced by `media?: MediaRead`
  // dataloaders.ts
  export function createRelationLoaders(db: DrizzlePostgresInstance, registry: SchemaRegistry, mediaUrls: MediaUrlResolver): RelationLoaders
  // handler.ts — `storage` is inserted after `db`
  export function createGraphQLHandler(registry, repos, fieldKeyMaps, resolver, db, storage: StorageAdapter, options, versioning?)
  ```
  The `media` parameter is required, so the type checker finds every caller. `createDrizzleContentRepository` throws at construction when `relations` contains a `type: 'media'` relation and `media` is absent. The message: `createDrizzleContentRepository: relations include media fields, so options.media is required`. That's a fatal setup error, and it suggests no fix beyond the option it names.

- [ ] **Step 1: Write the failing tests.**
  - In `media-public-url.integration.test.ts`, add a test with its own content type and a media field. Model the fixture on `media-reference-count`'s `makeMediaUsageFixture`, or on a single-type registry built with `buildSchemaRegistry` the way that file does. Name the type with this file's own prefix, so its tables don't collide.
  - `it('embeds the same public_url address over REST and GraphQL')`:
    - Insert a legacy media row (default local url, no key) and a published item holding it.
    - Public REST GET of the item: the media field's `url` is `'https://cdn.example.com/assets/uploads/image/<name>.png'`.
    - A GraphQL query for the same item's media `url` gives the identical string.
    - Mutations: the media branch of `resolveRelationField` skips `present`, which fails both; `createRelationLoaders` passes a resolver built from a different adapter, which fails GraphQL only.
  - In `content.test.ts`: `it('refuses relations with media and no options.media')` expects the exact message above. Mutation: the guard is missing.
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement.**
  - **`resolveRelationField`:** presents each media row before caching it. The counter's `reference_count` is still set when `media.counter` is present.
  - **`content.ts`:** passes `options.media` through.
  - **`createRelationLoaders`:** passes `{ urls: mediaUrls }`, with no counter: GraphQL's `Media` has no count.
  - **`createGraphQLHandler`:** builds `createMediaUrlResolver(storage)` once and hands it to `createRelationLoaders` in the `context` factory.
  - **`app.ts`:**
    - Build one `mediaUrls = createMediaUrlResolver(storage)` beside `mediaCounter`.
    - `makeRepo` passes `media: { urls: mediaUrls, counter: mediaCounter }`.
    - The `createGraphQLHandler` call passes `storage`.
  - **Test call sites:** update them mechanically. Pass `{ urls: createMediaUrlResolver(createLocalAdapter()) }` wherever no specific adapter matters. Where a test passed `mediaCounter`, pass it as `counter`.
- [ ] **Step 4: Run** every test file in the list above, plus the new one. Expected: PASS. Verify red under each mutation.
- [ ] **Step 5: Gates.** Run `pnpm typecheck` and `pnpm lint`.
- [ ] **Step 6: Commit.** `feat(api): build embedded media addresses on REST and GraphQL`

### Task 6: Docs, ADR and changesets

**Files:**
- Modify: `docs/configuration.md`: the adapters table rows for all three adapters, the per-adapter sections, and a new subsection "Serving media from your own domain".
- Create: `docs/adr/api/0016-media-url-built-on-read.md`, following the shape of `docs/adr/api/0014-media-reference-count-derived.md`.
- Create: `.changeset/media-public-url-core.md`, `.changeset/media-public-url-db.md` and `.changeset/media-public-url-api.md`.

- [ ] **Step 1: `docs/configuration.md`.**
  - Add `public_url?` to each adapter's options cell.
  - The new subsection covers these points, per the spec's section 6:
    - what `public_url` does;
    - that `<key>` includes `prefix` or `folder`;
    - the local adapter appends `/uploads`;
    - the CloudFront shape: origin at the bucket root, a private bucket, and Origin Access Control;
    - uploads still go straight to the bucket;
    - existing items follow automatically;
    - links pasted into content do not.
- [ ] **Step 2: The ADR.** Context is #166 and this spec. Decision: the address is built on read from `storage_key` and the current adapter; the stored `url` is a fallback and a rollback aid. Consequences:
  - the rollback behaviour from the spec's section 3, including the `storage_key` returned by an older API and an older CLI's migrate dropping the column;
  - adapter switching, from the "Decided calls" section.
- [ ] **Step 3: Changesets.**
  - **Core** (minor): `StorageAdapter.keyFromUrl` and `CreateMediaInput.storage_key`.
  - **db** (minor): the new nullable `media.storage_key` column. Upgrade note: run `manguito migrate` after upgrading. Until a project migrates, media uploads fail because the column doesn't exist.
  - **api** (minor):
    - `public_url` on all three adapters, and media addresses built on read.
    - Delete finds files by saved key.
    - Upgrade notes:
      - Run `manguito migrate`.
      - `createGraphQLHandler` takes a new required `storage` argument after `db`.
      - Nothing about `createDrizzleContentRepository`, `resolveRelationField` or `createRelationLoaders`: none is exported (`packages/api/src/index.ts` and `packages/api/src/graphql/index.ts`, whose only export is `createGraphQLHandler`).
- [ ] **Step 4:** Run `pnpm lint:plans docs/superpowers/plans/2026-12-16-media-public-url.md` (it checks this plan's links), then `pnpm lint`.
- [ ] **Step 5: Commit.** `docs: document the media public_url setting`

### Final gates

- [ ] Run `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test` and `pnpm smoke`. Check each exit code. `pnpm test`'s global setup generates a migration that adds `storage_key` to the test database's `media` table. Confirm that no test fails on a missing `storage_key` column.
