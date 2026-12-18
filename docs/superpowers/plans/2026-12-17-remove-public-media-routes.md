# Remove the Public Media Routes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The public API stops listing or serving media on its own: `GET <prefix>/media` and `GET <prefix>/media/:id` go away, public embedded media loses `reference_count` (and so does the `MediaValue` type resolvers read it through), and every unmatched request gets the JSON `NOT_FOUND` envelope.

**Architecture:** `createCmsApp` gains an app-wide not-found handler. The public media route module and its two `PublicPaths` builders are deleted, and the public OpenAPI document drops their entries. Public repositories stop counting media usage, and the public document describes embedded media with its own schema that has no count.

**Tech Stack:** TypeScript, Hono, @hono/zod-openapi, drizzle raw `sql`, Vitest.

**Spec:** [docs/superpowers/specs/2026-12-17-remove-public-media-routes-design.md](../specs/2026-12-17-remove-public-media-routes-design.md)

## Global Constraints

- The not-found body is exactly `{ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }` with status 404.
- Admin media routes and their responses (including `reference_count`) don't change; the admin OpenAPI document keeps the `MediaItem` component.
- GraphQL doesn't change: its `Media` type has no count and never had one.
- No new config key; `createCmsApp` options don't change.
- Changesets: `@bobbykim/manguito-cms-api` minor, `@bobbykim/manguito-cms-core` minor, `@bobbykim/manguito-cms-cli` patch.
- The api resolves core through core's `dist`: after changing core, run `pnpm --filter @bobbykim/manguito-cms-core build` before api typecheck or tests.
- Never run sandbox commands that read `apps/sandbox/.env` (real services).
- Layer boundaries: core changes import nothing new; the cli generator only emits a string.
- Each test names the mutation it rejects in a `// MUTATION:` comment and is seen failing under that mutation before the code that makes it pass.
- Run api tests with `cd packages/api && npx dotenv -e ../../.env.test -- vitest run <file>` (the test DB container must be up: `pnpm db:test:up`).
- Gates before the branch is done: `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`. Check each exit code, not the tail of the output.

## Review Focus

1. **Routes registered after `createCmsApp` returns** (the Lambda and Vercel admin static route, `adminStaticRoute` in `packages/cli/src/codegen/server-entries.ts`) must still answer; a not-found implemented as a late catch-all route would shadow them. Pinned by Task 1's second test.
2. **The admin media library** must keep listing media with `reference_count`. Covered by the existing `fills the count on every row of the media list` test in `media-reference-count.integration.test.ts`, which Task 3 must leave passing unchanged.
3. **Versioned apps:** `/api/media/<uuid>` with two live versions must get `NOT_FOUND`, not `VERSION_NOT_FOUND`, because the catch-all `${prefix}/:version/*` sees it first. Pinned by Task 2's versioned-routes test.
4. **A strict public schema with a leftover count:** if the public repositories still fill `reference_count`, the strict public media schema must reject the response. Pinned by Task 3's response-shapes change.
5. **Unknown admin API paths** keep their auth behaviour: `authMiddleware` on `<adminPrefix>/api/*` runs before the not-found handler, so an unauthenticated request still gets 401. Checked by reading: Task 1 adds no middleware, only `app.notFound`.

---

### Task 1: App-wide not-found handler

**Files:**
- Modify: `packages/api/src/middleware/error.ts` (add `notFoundHandler`)
- Modify: `packages/api/src/app.ts` (register it next to `app.onError(errorHandler)`)
- Test: `packages/api/src/__tests__/app.test.ts`

**Interfaces:**
- Produces: `export const notFoundHandler: NotFoundHandler` in `middleware/error.ts` (Hono's `NotFoundHandler` type), answering `c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }, 404)`.

- [ ] **Step 1: Write the failing tests** in a new `describe('createCmsApp — not found', …)` in `app.test.ts`, building the app with the file's existing `mockStorage`, `mockRegistry`, `mockDb`:

```ts
it('answers an unmatched path with the NOT_FOUND envelope', async () => {
  // MUTATION: drop app.notFound. Hono answers with plain-text "404 Not Found".
  const { app } = createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb })
  const res = await app.request('/nowhere')
  expect(res.status).toBe(404)
  expect(await res.json()).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } })
})

it('still lets a route registered after createCmsApp answer', async () => {
  // MUTATION: implement not-found as app.all('*', …) at the end of
  // createCmsApp. The later route (as the Lambda/Vercel admin static route is)
  // is then shadowed and this gets the 404.
  const { app } = createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb })
  app.get('/admin/*', (c) => c.text('panel'))
  const res = await app.request('/admin/media')
  expect(res.status).toBe(200)
  expect(await res.text()).toBe('panel')
})
```

- [ ] **Step 2: Run and see the first test fail**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/app.test.ts`
Expected: FAIL on `answers an unmatched path…` (`res.json()` throws on the plain-text body). The second test passes already; verify it red under its mutation in Step 4.

- [ ] **Step 3: Implement** `notFoundHandler` and call `app.notFound(notFoundHandler)` right after `app.onError(errorHandler)` in `createCmsApp`.

- [ ] **Step 4: Verify green, then verify each test red under its mutation**

Run the Step 2 command. Expected: PASS. Then apply each `// MUTATION:` temporarily (remove the `app.notFound` call; replace it with `app.all('*', notFoundHandler-equivalent)` at the end of `createCmsApp`), run, see the matching test fail, and restore.

- [ ] **Step 5: Gates and commit**

Run `pnpm --filter @bobbykim/manguito-cms-api typecheck` and `pnpm --filter @bobbykim/manguito-cms-api lint`, both exit 0, plus the whole api suite (`cd packages/api && npx dotenv -e ../../.env.test -- vitest run`) green. If an existing test asserted Hono's plain-text 404, update it to the envelope and note it in the commit body.

```bash
git add packages/api/src/middleware/error.ts packages/api/src/app.ts packages/api/src/__tests__/app.test.ts
git commit -m "feat(api): answer unmatched requests with the NOT_FOUND envelope"
```

### Task 2: Remove the public media routes

**Files:**
- Delete: `packages/api/src/routes/media.ts`
- Create: `packages/api/src/media-types.ts` (`VALID_MEDIA_TYPES`, moved verbatim)
- Modify: `packages/api/src/openapi/field-schemas.ts`, `openapi/admin-document.ts`, `openapi/public-document.ts` (import `VALID_MEDIA_TYPES` from `../media-types.js`; public document drops its two media `get(...)` entries)
- Modify: `packages/api/src/paths.ts` (`PublicPaths` and `createPublicPaths` keep only `openapi`)
- Modify: `packages/api/src/app.ts` (drop `registerPublicMediaRoutes` import and call; rewrite the `versionRoutePaths` comment that names `/api/media`)
- Modify: `packages/api/src/versions.ts` (the `classifyVersion` comment)
- Test: `__tests__/app.test.ts`, `__tests__/versioned-routes.integration.test.ts`, `__tests__/paths.test.ts`, `__tests__/invalid-id.integration.test.ts`, `__tests__/versions.test.ts` (comment), `__tests__/graphql.integration.test.ts` (comment), `__tests__/media-public-url.integration.test.ts`, `routes/__tests__/query-params.pagination.test.ts`, `openapi/__tests__/public-document.test.ts`, `openapi/__tests__/response-shapes.integration.test.ts`

**Interfaces:**
- Consumes: Task 1's `notFoundHandler` (it answers the removed paths).
- Produces: `export const VALID_MEDIA_TYPES: ReadonlySet<'image' | 'video' | 'file'>` in `packages/api/src/media-types.ts`. `PublicPaths` is `{ openapi(): string }`.

- [ ] **Step 1: Write the failing tests**

In `app.test.ts`'s `createCmsApp — not found` describe:

```ts
it.each([
  ['/api', '/api/media'],
  ['/api', '/api/media/00000000-0000-4000-8000-000000000000'],
  ['/content-api', '/content-api/media'],
])('has no public media route under %s: %s is NOT_FOUND', async (prefix, path) => {
  // MUTATION: keep registerPublicMediaRoutes in createCmsApp. The list then
  // answers 200, and the item reaches mockDb instead of the 404 envelope.
  const { app } = createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb, prefix })
  expect(app.routes.map((r) => r.path)).not.toContain(`${prefix}/media`)
  const res = await app.request(path)
  expect(res.status).toBe(404)
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')
})
```

In `versioned-routes.integration.test.ts`, replace `does not swallow /api/media/:id` with:

```ts
it('answers /api/media/:id with NOT_FOUND, not a version error, when versions are live', async () => {
  // MUTATION: make classifyVersion answer 'unknown' for 'media' (drop the ^
  // anchor or the shape check). The catch-all then answers VERSION_NOT_FOUND.
  const res = await makeApp(TWO_LIVE).request('/api/media/00000000-0000-0000-0000-000000000000')
  expect(res.status).toBe(404)
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')
})
```

Its media-table setup comment ("needed here only so GET /api/media/:id has somewhere to look") is rewritten or the table creation removed if nothing else in the file reads `media`.

In `public-document.test.ts`: remove `mediaList` and the `'/api/media/{id}'` entries from the expected path list, `LIMITED`, `ERRORS` and the uuid-param test (keep the taxonomy item's uuid check). Keep `toOpenApiPath`'s second assertion with a path that still exists, such as `/api/content`. Add `// MUTATION: leave the media entries in buildPublicDocument.` to `lists every public route…`.

- [ ] **Step 2: Run and see the new tests fail**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/app.test.ts src/__tests__/versioned-routes.integration.test.ts src/openapi/__tests__/public-document.test.ts`
Expected: FAIL: the media routes still answer (200 for the list), and the public document still lists `/api/media`.

- [ ] **Step 3: Implement** the removals listed under **Files**. Then update the remaining tests that called the removed routes:
  - `paths.test.ts`: `createPublicPaths` asserts only `openapi()`.
  - `invalid-id.integration.test.ts`: replace `expect(keys).toContain('GET /api/media/:id')` with the public taxonomy item route the fixture registers, pasted from `app.routes` (a public `:id` route must stay in the loop).
  - `media-public-url.integration.test.ts`: in `builds a legacy row's address…`, drop the public request; the admin assertion stays.
  - `query-params.pagination.test.ts`: drop the `'public media'` row; rename the test to `the admin media list refuses per_page above PAGINATION.MAX_PER_PAGE`.
  - `response-shapes.integration.test.ts`: `the media list and item` requests `/admin/api/media` and `/admin/api/media/${ids.media}` through `authenticatedRequest(app, 'admin', 'GET', …)`, moved into `describe('admin responses match the admin shapes')`; its duration mutation comment stays.
  - Comments in `versions.ts`, `versions.test.ts`, `graphql.integration.test.ts` and `app.ts` that cite `/api/media` as the catch-all's or the deprecation middleware's example now cite `/api/taxonomy/<type>` (an unversioned route under the prefix that `${prefix}/:version/*` also sees).

- [ ] **Step 4: Verify green, then red under each mutation**

Run the Step 2 command plus the other touched test files. Expected: PASS. Apply each new test's `// MUTATION:` temporarily, see it fail, restore. Confirm `command grep -rn "routes/media\|mediaCollection\|registerPublicMediaRoutes" packages/api/src` lists only admin paths (`createAdminPaths`, `routes/admin/media.ts`) and admin tests.

- [ ] **Step 5: Gates and commit**

`pnpm --filter @bobbykim/manguito-cms-api typecheck` and `lint` exit 0; the whole api suite is green.

```bash
git add -A packages/api/src
git commit -m "feat(api): remove the public media routes"
```

### Task 3: Drop `reference_count` from public embedded media

**Files:**
- Modify: `packages/api/src/relations.ts` (`MediaRead` becomes `{ urls: MediaUrlResolver }`; the media branch of `resolveRelationField` no longer counts)
- Modify: `packages/api/src/app.ts` (public `makeRepo` passes `media: { urls: mediaUrls }`; the `mediaCounter` constant, its comment and the `createMediaReferenceCounter` import go)
- Modify: `packages/api/src/openapi/field-schemas.ts` (add `publicMediaSchema()`, used for the `'public'` surface's media fields)
- Test: `__tests__/media-reference-count.integration.test.ts`, `openapi/__tests__/response-shapes.integration.test.ts`, `openapi/__tests__/public-document.test.ts`

**Interfaces:**
- Consumes: Task 2's `VALID_MEDIA_TYPES` from `media-types.ts`.
- Produces: `export function publicMediaSchema()` in `field-schemas.ts`: `mediaItemSchema()`'s fields without `reference_count`, a `z.strictObject`, registered as `.openapi('PublicMedia')`. `MediaRead = { urls: MediaUrlResolver }`.

- [ ] **Step 1: Write the failing tests**

In `media-reference-count.integration.test.ts`, replace `embeds media in a public read with its derived count` with:

```ts
it('embeds media in a public read without a reference count', async () => {
  // MUTATION: keep passing the counter to the public repositories. The
  // embedded media then carries reference_count 2, which counts the second item.
  const x = await insertMedia()
  const p1 = await create({ photo: x })
  await create({ photo: x })
  const res = await app.request(`/api/${fx.basePath}/${p1.slug}`)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { data: { photo: Record<string, unknown> } }
  expect(body.data.photo['id']).toBe(x)
  expect(body.data.photo).not.toHaveProperty('reference_count')
  expect(await count(x)).toBe(2) // the admin read still counts both
})
```

(`count` is the file's existing helper that reads `reference_count` through the admin route.) Rename the describe to `media embedded in public content reads`, if it differs.

In `public-document.test.ts`, the two timestamp tests read `PublicMedia` instead of `MediaItem`, and a new test:

```ts
it('describes embedded media without a reference count', () => {
  // MUTATION: keep mediaItemSchema() for the public surface's media fields.
  const schemas = (doc.components?.schemas ?? {}) as Record<string, { properties?: Record<string, unknown> }>
  expect(schemas['MediaItem']).toBeUndefined()
  expect(schemas['PublicMedia']!.properties).not.toHaveProperty('reference_count')
  expect(schemas['PublicMedia']!.properties).toHaveProperty('url')
})
```

`response-shapes.integration.test.ts`'s `a taxonomy list and item` test (its tag embeds `tag_image`) gains a second mutation line: `// MUTATION: keep the counter on public reads. The strict PublicMedia schema then rejects reference_count.`

- [ ] **Step 2: Run and see them fail**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/media-reference-count.integration.test.ts src/openapi/__tests__/public-document.test.ts`
Expected: FAIL: the embedded media has `reference_count`, and the public document has `MediaItem` and no `PublicMedia`.

- [ ] **Step 3: Implement** the changes under **Files**. Update the `MediaRead` doc comment: it only presents rows (builds `url`, drops `storage_key`). Fix any test call site that passed `counter` (`command grep -rn "counter:" packages/api/src` should list none for `MediaRead` afterwards).

- [ ] **Step 4: Verify green, then red under each mutation**

Run the Step 2 command plus `src/openapi/__tests__/response-shapes.integration.test.ts`, `src/openapi/__tests__/document-parity.integration.test.ts` and `src/__tests__/media-public-url.integration.test.ts`. Expected: PASS. Apply each mutation (pass `counter: createMediaReferenceCounter(db, registry)` again in `makeRepo` with the counting branch restored; use `mediaItemSchema()` for public media fields), see the named tests fail, restore.

- [ ] **Step 5: Gates and commit**

`pnpm --filter @bobbykim/manguito-cms-api typecheck` and `lint` exit 0; the whole api suite is green.

```bash
git add -A packages/api/src
git commit -m "feat(api): drop the reference count from public embedded media"
```

### Task 4: Resolver media types

**Files:**
- Modify: `packages/core/src/programmatic/defineProgrammaticField.ts` (`MediaValue` loses `reference_count`; its comment names `publicMediaSchema`)
- Modify: `packages/api/src/openapi/__tests__/media-value.test.ts` (pin `MediaValue` to `publicMediaSchema`)
- Modify: `packages/cli/src/codegen/manguito-env.ts` (`MEDIA_TYPE` becomes `'MediaValue'`; the field-type comment above it drops "reference_count only over REST, hence the union below")
- Modify: `packages/cli/src/codegen/__tests__/manguito-env.test.ts`
- Modify: `packages/core/type-tests/augmented/schemas.d.ts` (comment only: the generator's media type is now `MediaValue`)
- Modify: `apps/sandbox/src/manguito-env.d.ts` (each `MediaValue | Omit<MediaValue, 'reference_count'>` becomes `MediaValue`)
- Modify: `docs/programmatic-fields.md` (the example and the field-type table row)

**Interfaces:**
- Consumes: Task 3's `publicMediaSchema()`.
- Produces: `MediaValue` = `publicMediaSchema()`'s output type.

- [ ] **Step 1: Write the failing tests**

`media-value.test.ts`: the assertion becomes `expectTypeOf<z.output<ReturnType<typeof publicMediaSchema>>>().toEqualTypeOf<MediaValue>()`, with `// MUTATION: leave reference_count on MediaValue.`

`manguito-env.test.ts`, `types each field by its field type`: `const media = 'MediaValue'`, with `// MUTATION: keep the Omit union in MEDIA_TYPE.` In `compiles against core`, drop the `'reference_count' in hero` line and its `${count}` use, and change the `@ts-expect-error` comment to `MediaValue has no reference_count` (the line `void hero?.reference_count` stays: it must still be an error).

- [ ] **Step 2: Run and see them fail**

Run: `pnpm --filter @bobbykim/manguito-cms-api typecheck` (Expected: exit non-zero, `toEqualTypeOf` mismatch on `reference_count`) and `cd packages/cli && npx vitest run src/codegen/__tests__/manguito-env.test.ts` (Expected: FAIL in `types each field by its field type`).

- [ ] **Step 3: Implement** the core and cli changes under **Files**, then `pnpm --filter @bobbykim/manguito-cms-core build`. Update the sandbox file and `docs/programmatic-fields.md` (its table row reads `` `MediaValue` ``, and the note about GraphQL lacking `reference_count` goes). Confirm `command grep -rn "Omit<MediaValue" packages apps docs --include=*.ts --include=*.md` lists only historical `docs/superpowers` files.

- [ ] **Step 4: Verify green, then red under each mutation**

Run the Step 2 commands plus `pnpm --filter @bobbykim/manguito-cms-core typecheck` (it also compiles `type-tests/augmented`) and `pnpm --filter sandbox typecheck`. Expected: all exit 0 / PASS. Apply each mutation, see its test fail, restore (rebuild core after touching it).

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/api/src/openapi/__tests__/media-value.test.ts packages/cli/src/codegen apps/sandbox/src/manguito-env.d.ts docs/programmatic-fields.md
git commit -m "feat(core): MediaValue matches the public media object, without reference_count"
```

### Task 5: Records, docs and changesets

**Files:**
- Create: `docs/adr/api/0017-no-public-media-routes.md`
- Modify: `docs/adr/api/0014-media-reference-count-derived.md`, `docs/adr/api/0002-public-admin-split.md`, `docs/v2/graphql-security.md`, `docs/v2/backlog.md`, `packages/api/CONTEXT.md`
- Create: `.changeset/remove-public-media-routes-api.md`, `.changeset/remove-public-media-routes-core.md`, `.changeset/remove-public-media-routes-cli.md`

**Interfaces:** none.

- [ ] **Step 1: ADR api/0017**, front matter `status: accepted`, same layout as ADR api/0016: the decision (no public media routes; public embedded media has no `reference_count`; unmatched requests get the `NOT_FOUND` envelope), the context (#166 accepted public addresses, relying on unguessable keys, which the list undid), the considered options from the spec's **Approaches**, and consequences (breaking for callers of the routes; public reads run one query fewer per batch with media; the admin keeps the count). Link the spec.

- [ ] **Step 2: Update the existing records**
  - ADR api/0014: "Public content reads that embed media fill it too", and the consequence that says each public read that embeds media runs one more count query, now say public reads don't fill the count, citing ADR api/0017. Also its consequence that "every public read that embeds media fails" before `manguito migrate` must be re-read: public reads no longer run the count query, so narrow it to media reads.
  - ADR api/0002's **Known limitation** and `docs/v2/graphql-security.md`'s **Known limitation (carried over from REST)**: media addresses stay public by design (#166, accepted, with the reason), and the public API no longer lists media (ADR api/0017).
  - `docs/v2/backlog.md` §2 **Gated media serving**: closed as accepted in #166; the public list was removed (ADR api/0017). If §2 is then empty, say "Nothing open." as §1 does.
  - `packages/api/CONTEXT.md`, the versioned-routes entry: `PublicPaths` holds only the OpenAPI document; media reaches the public API only embedded in content and taxonomy responses.

- [ ] **Step 3: Changesets.** Core (minor): `MediaValue` no longer has `reference_count`, matching the media object public reads embed; a resolver reading it gets a type error, and the value was never present over GraphQL. Cli (patch): the generated `manguito-env.d.ts` types media fields as `MediaValue`; upgrade note: run `manguito types` (or `manguito dev`) to regenerate the committed file, since `manguito validate` fails while it is out of date. Api: `.changeset/remove-public-media-routes-api.md`, `'@bobbykim/manguito-cms-api': minor`. Summary: the public media routes are removed; public embedded media has no `reference_count`; unmatched requests get 404 `NOT_FOUND` in the envelope instead of plain text. **Upgrade notes:** `GET <prefix>/media` and `GET <prefix>/media/:id` now answer 404 (use the media embedded in content and taxonomy responses, or the admin media routes); drop any reliance on `reference_count` in public responses; the public OpenAPI document no longer has the media paths and names embedded media `PublicMedia`.

- [ ] **Step 4: Check and commit**

Run: `pnpm lint:plans docs/superpowers/plans/2026-12-17-remove-public-media-routes.md` and `pnpm lint`. Expected: both exit 0.

```bash
git add docs/adr packages/api/CONTEXT.md docs/v2 .changeset/remove-public-media-routes-*.md
git commit -m "docs: record removing the public media routes"
```

- [ ] **Step 5: All gates**

Run, checking each exit code: `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`. Expected: all exit 0. `pnpm test` covers every package; a cli or admin test that called `/api/media` fails here and is fixed in this step.
