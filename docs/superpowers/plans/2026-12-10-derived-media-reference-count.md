# Derived media reference count Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `reference_count` on every media response is computed from the media columns at read time, and the stored-counter bookkeeping on content writes is removed (fixes #136, #137).

**Architecture:** A new pure module enumerates, from the `SchemaRegistry`, every path by which a media column reaches an owning content/taxonomy row (paragraph hops joined on `parent_id`/`parent_type`/`parent_field`). A counter built on it answers "how many distinct items hold each of these ids" and "which ids are held at all" in one query. The media repository and the public content repositories' media resolution read counts from it; content writes stop touching counts.

**Tech Stack:** TypeScript, Hono, Drizzle `sql` templates, Postgres, Vitest.

**Spec:** [docs/superpowers/specs/2026-12-10-derived-media-reference-count-design.md](../specs/2026-12-10-derived-media-reference-count-design.md)

## Global Constraints

- Meaning is per **item**: one item holding an id in several places counts 1 (ADR api/0007, carried into 0014).
- Media columns are every field with `field_type` `image`, `video` or `file` and a non-null `db_column`, **tombstoned fields (`removed: true`) included**.
- A paragraph row counts only through a chain whose every link matches `parent_type` (parent table name) **and** `parent_field` (a paragraph field the parent's type declares), ending at an existing content/taxonomy row.
- `reference_count: number` stays in every media response shape; `mediaItemSchema()` is not changed.
- The `reference_count` column stays in `packages/db/src/codegen/index.ts`, unread and unwritten.
- Identifiers in generated SQL go through `quoteIdent` (relations.ts); table names come from the registry only.
- Layer rule: api imports from core and db only. No `throw` for expected conditions.
- Gates before each commit that touches code: `pnpm lint`, `pnpm typecheck`, and the api tests named in the task; before the branch is done: `pnpm lint && pnpm build:packages && pnpm typecheck && pnpm test && pnpm smoke`.
- Run api tests with: `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run <file>` (needs `pnpm db:test:up`).
- Commits: `type(scope): subject`, ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A registry table that does not exist in the database.** Production tables always exist after migrate, but a test app whose registry names a table the test never created will now 500 on media reads. Expected: fix the test's setup, never make the query skip missing tables. (Task 2 step 6 runs the whole api suite for this.)
2. **Media id held twice by one item through different paths** (top-level and a nested paragraph). Expected count 1. Pinned in Task 1.
3. **Two paragraph fields of the same paragraph type on one owner** (same table, different `parent_field`). Expected: each field's rows reach the owner only through its own field name; a row whose `parent_field` names neither does not count. Pinned in Task 1.
4. **`orphaned=true` pagination totals** must use the same predicate as the page. Pinned in Task 2.
5. **A registry with no media columns.** Counter returns 0 for every id, issues no query, and the orphaned filter matches every media row. Pinned in Tasks 1 and 2.

---

### Task 1: The media reference counter

**Files:**
- Create: `packages/api/src/media-usage.ts`
- Modify: `packages/api/src/relations.ts` (export `quoteIdent`)
- Test: `packages/api/src/__tests__/media-usage.test.ts` (unit), `packages/api/src/__tests__/media-usage.integration.test.ts` (db)

**Interfaces:**
- Produces:
  ```ts
  // One way a media column reaches an owning content/taxonomy row.
  export type MediaReferencePath = {
    ownerTable: string                                  // content or taxonomy table
    hops: Array<{ table: string; parentField: string }> // paragraph tables, innermost first; [] for a top-level column
    mediaColumn: string                                 // column on hops[0].table, or on ownerTable when hops is []
  }
  export function mediaReferencePaths(registry: SchemaRegistry): MediaReferencePath[]

  export type MediaReferenceCounter = {
    // Every input id is a key; unreferenced ids map to 0. No query when ids is empty or there are no paths.
    count(ids: readonly string[]): Promise<Map<string, number>>
    // A boolean SQL condition true when the media row aliased by `mediaIdColumn` is held by any item.
    // `sql\`false\`` when there are no paths.
    isReferenced(mediaIdColumn: SQL): SQL
  }
  export function createMediaReferenceCounter(db: DrizzlePostgresInstance, registry: SchemaRegistry): MediaReferenceCounter
  ```
- `quoteIdent(name: string): string` becomes exported from `relations.ts` (body unchanged).

**Path enumeration** (`mediaReferencePaths`): for each type in `registry.content_types` and `registry.taxonomy_types`, owner table `type.db.table_name`:
- each media field → `{ ownerTable, hops: [], mediaColumn }`;
- each paragraph field (`db_column === null` and `paragraphTypeOf(f, registry)` from `relation-input.ts` defined) → recurse into that paragraph type with the hop `{ table: pType.db.table_name, parentField: f.name }` prepended to the hops collected so far; each media field of that paragraph type yields a path; its own paragraph fields recurse the same way. The parser rejects paragraph cycles (`CIRCULAR_REFERENCE`), so recursion terminates.

**SQL per path** (the algorithm the builder cannot infer; aliases illustrative). For hops `[P0 'f0', P1 'f1']`, owner `R`:

```sql
SELECT h0."col" AS media_id, 'R' AS owner_table, r.id AS owner_id
FROM "P0" h0
JOIN "P1" h1 ON h1.id = h0.parent_id AND h0.parent_type = 'P1' AND h0.parent_field = 'f0'
JOIN "R"  r  ON r.id  = h1.parent_id AND h1.parent_type = 'R'  AND h1.parent_field = 'f1'
WHERE h0."col" IS NOT NULL [AND h0."col" = ANY($ids::uuid[])]
```

Top-level path: `SELECT r."col", 'R', r.id FROM "R" r WHERE r."col" IS NOT NULL [...]`. `count` runs `SELECT media_id, COUNT(*)::int AS n FROM (SELECT DISTINCT media_id, owner_table, owner_id FROM (<paths UNION ALL>) a) d GROUP BY media_id`. `isReferenced(col)` is `EXISTS (SELECT 1 FROM (<paths UNION ALL, unfiltered>) a WHERE a.media_id = <col>)`.

- [ ] **Step 1: Write the unit tests for `mediaReferencePaths`** in `media-usage.test.ts`, building the registry through core's `buildSchemaRegistry` + `parseOrThrow` (from `./relation-cardinality.fixture`) with: content `content--mu_page` (top-level `photo` image; paragraph field `cards` → `paragraph--mu_card`; paragraph field `extras` → the same `paragraph--mu_card`), `paragraph--mu_card` (`card_image` image; paragraph field `inner` → `paragraph--mu_inner`), `paragraph--mu_inner` (`inner_file` file), taxonomy `taxonomy--mu_tag` (`icon` image). Assertions (use `expect.arrayContaining` + exact length):
  - `it('lists a top-level media column with no hops')` → contains `{ ownerTable: pageTable, hops: [], mediaColumn: 'photo' }`.
  - `it('lists each paragraph field of a shared paragraph type as its own path')` → contains both `hops: [{ table: cardTable, parentField: 'cards' }]` and `hops: [{ table: cardTable, parentField: 'extras' }]` with `mediaColumn: 'card_image'`. *Rejects:* keying paths by paragraph table instead of field.
  - `it('walks nested paragraphs innermost first')` → contains `{ ownerTable: pageTable, hops: [{ table: innerTable, parentField: 'inner' }, { table: cardTable, parentField: 'cards' }], mediaColumn: 'inner_file' }`. *Rejects:* stopping at one level, or outermost-first hops.
  - `it('includes taxonomy owners')` → contains `{ ownerTable: tagTable, hops: [], mediaColumn: 'icon' }`.
  - `it('includes a tombstoned media field')` → after setting `removed: true` on the parsed `photo` field (hand-modified parser output; the only invariant modelled is that a tombstone keeps its `db_column`), the `photo` path is still listed. *Rejects:* filtering on `!f.removed`.
  - `it('returns no paths for a registry without media fields')` → `[]`.
  - Total length for the full registry: 1 (photo) + 2 (card_image ×2 fields) + 2 (inner_file under each) + 1 (icon) = 6.
- [ ] **Step 2: Run** `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run src/__tests__/media-usage.test.ts` — Expected: FAIL, module `../media-usage` not found.
- [ ] **Step 3: Implement `mediaReferencePaths`** and export `quoteIdent`.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Write the integration tests** in `media-usage.integration.test.ts`. Same registry as Step 1; create the `media` table as `relation-cardinality.delete.integration.test.ts`'s `ensureMediaTable` does, then each type's table with `tableSql` (paragraph tables need the `parent_id`, `parent_type`, `parent_field`, `order` system fields the parser gives them); drop them in `afterAll`. Insert rows directly with SQL and `insertParagraph`. Call `createMediaReferenceCounter(db, registry).count([...])`:
  - `it('counts one item once across top-level and nested paragraphs')`: page holds `m` as `photo`, in a `cards` card, and in that card's `inner` row → `m` → 1. *Rejects:* counting slots (`COUNT(*)` without `DISTINCT`).
  - `it('counts distinct items')`: two pages hold `m` → 2.
  - `it('ignores a paragraph row whose owner row is gone')`: card under a page id with no page row → 0. *Rejects:* trusting `parent_id` without joining the owner.
  - `it('ignores a paragraph row under a field the parent type does not declare')`: card with `parent_field = 'dropped'` under an existing page → 0. *Rejects:* joining without `parent_field`.
  - `it('counts taxonomy owners')`: tag `icon = m` → 1.
  - `it('maps unreferenced ids to 0')`: fresh media id → `Map` has it with 0.
  - `it('isReferenced matches exactly the held media')`: `SELECT id FROM media WHERE id = ANY(...) AND ${counter.isReferenced(sql.raw('media.id'))}` over a held and an unheld id returns only the held one.
  - `it('needs no tables for a registry without media fields')`: a counter over a registry whose only type has no media fields returns 0 for an id, and `isReferenced` yields no rows, with no error.
- [ ] **Step 6: Run** `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run src/__tests__/media-usage.integration.test.ts` — Expected: FAIL, `createMediaReferenceCounter` is not exported.
- [ ] **Step 7: Implement `createMediaReferenceCounter`.** Bind ids as one `uuid[]` parameter (`sql.param(ids)` with `::uuid[]`, as `ownParagraphRowIds` does).
- [ ] **Step 8: Run** Steps 2 and 6's commands, then `pnpm --filter @bobbykim/manguito-cms-api lint && pnpm --filter @bobbykim/manguito-cms-api typecheck` — Expected: all PASS.
- [ ] **Step 9: Commit**
  ```bash
  git add packages/api/src/media-usage.ts packages/api/src/relations.ts packages/api/src/__tests__/media-usage.test.ts packages/api/src/__tests__/media-usage.integration.test.ts
  git commit -m "feat(api): count media references from the media columns"
  ```

---

### Task 2: Media routes read the derived count

**Files:**
- Modify: `packages/api/src/repositories/media.ts`, `packages/api/src/app.ts` (`createMediaRepository(db)` call)
- Modify callers of `createMediaRepository(db)`: `packages/api/src/__tests__/system-timestamps.integration.test.ts`, `packages/api/src/openapi/__tests__/openapi.fixture.ts`, `packages/api/src/__tests__/field-divergence.integration.test.ts`
- Create: `packages/api/src/__tests__/media-reference-count.ts` (test helper)
- Test: `packages/api/src/__tests__/media-reference-count.integration.test.ts`

**Interfaces:**
- Consumes: `createMediaReferenceCounter`, `MediaReferenceCounter` (Task 1).
- Produces: `createMediaRepository(db: DrizzlePostgresInstance, registry: SchemaRegistry): MediaRepository`. Test helper `mediaReferenceCount(app: TestApp, id: string): Promise<number>` (GET `/admin/api/media/:id` as `'admin'` via `authenticatedRequest`, returns `data.reference_count`; fails the test on a non-200).

- [ ] **Step 1: Write the failing tests** in `media-reference-count.integration.test.ts`. Registry through the real parser: content `content--mrc_post` (base path `mrc-posts`; top-level `photo` image; paragraph field `cards` → `paragraph--mrc_card` with `card_image` image). Tables via `tableSql`; `seedRoleUsers(db)`; app via `createTestApp`. Writes go through the admin API (`authenticatedRequest(app, 'admin', 'POST' | 'PATCH', '/admin/api/content/content--mrc_post…')`), so this file also guards Task 4. Media rows inserted with SQL.
  - **#136 a** `it('keeps counting a photo when the cards that also held it are cleared')`: create with `photo: X, cards: [{card_image: X}]`; `PATCH {cards: []}` → `mediaReferenceCount(X)` 1, and `DELETE /admin/api/media/X` → 409 `MEDIA_IN_USE`. *Rejects:* any count built from the request body.
  - **#136 b** `it('keeps counting a card image when the photo is cleared')`: same item, `PATCH {photo: null}` → 1.
  - **#136 c** `it('counts an item once when a card adds the photo it already shows')`: create `photo: X`; `PATCH {cards: [{card_image: X}]}` → 1. *Rejects:* per-slot counting.
  - **#137** `it('overlapping photo changes on one item leave the old photo counted for the other item')`: items A and B both `photo: Y`. Add a `BEFORE UPDATE` trigger on the post table running `pg_sleep(0.3)` (drop it in `finally`), then `Promise.all` two PATCHes of A: `{photo: X}` and `{photo: Z}` → afterwards `mediaReferenceCount(Y)` is 1. The sleep holds both requests between their read of A and their update, making the old double release deterministic. *Rejects:* a count adjusted from a pre-update read.
  - **Drift** `it('reports the derived count whatever the stored column says')`: item holds X; `UPDATE media SET reference_count = 7 WHERE id = X` → 1; a fresh unused media with stored `reference_count = 3` → 0, and its `DELETE` → 200. *Rejects:* returning or checking the stored column.
  - **Orphaned** `it('lists exactly the unreferenced media as orphaned, with a matching total')`: with held X and unheld U inserted by this test, `GET /admin/api/media?orphaned=true&per_page=100` includes U, excludes X, and `meta.total` equals the count of rows returned when the result fits one page. *Rejects:* filtering the page but not the `COUNT(*)`.
  - **Alt-text PATCH** `it('returns the derived count from the alt-text update')`: X held by one item, `PATCH /admin/api/media/X {alt: 'a'}` → `data.reference_count` 1. *Rejects:* `update` returning `RETURNING *` unchanged.
  - **List** `it('fills the count on every row of the media list')`: `GET /admin/api/media?per_page=100` → X's row has 1.
- [ ] **Step 2: Run** `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run src/__tests__/media-reference-count.integration.test.ts` — Expected: FAIL. #136 a/b/c and #137 fail on counts (the delta path still runs); drift and orphaned fail on stored values.
- [ ] **Step 3: Implement.** `createMediaRepository(db, registry)` builds a counter once. `findOne`, `findMany`, `update`: after the existing SELECT/UPDATE, one `count` call for the returned ids, then overwrite each row's `reference_count`. `findMany({ orphaned: true })`: condition `NOT ${counter.isReferenced(sql.raw('"media".id'))}` in both the `COUNT(*)` and the page query. `create`: drop the `reference_count: 0` entry. Keep `incrementReferenceCount`/`decrementReferenceCount` for now (Task 4 removes them). Update every `createMediaRepository(db)` caller to pass its registry.
- [ ] **Step 4: Run** Step 2's command — Expected: PASS.
- [ ] **Step 5: Run** `pnpm --filter @bobbykim/manguito-cms-api lint && pnpm --filter @bobbykim/manguito-cms-api typecheck` — Expected: PASS.
- [ ] **Step 6: Run the whole api suite:** `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run > /tmp/claude-1000/s/015550041094/scratchpad/api-task2.log 2>&1; tail -40 /tmp/claude-1000/s/015550041094/scratchpad/api-task2.log` — Expected: the one failure is `admin.integration.test.ts`'s `'DELETE /admin/api/media/:id returns 409 MEDIA_IN_USE when reference_count > 0'`, which fakes use by seeding the stored column. Its registry has no media field, so it cannot hold the media for real: delete that test (#136 a above asserts the 409 through a real reference). Any `relation "…" does not exist` failure is Review Focus 1: create the missing table in that test's setup.
- [ ] **Step 7: Commit**
  ```bash
  git add -A packages/api/src
  git commit -m "fix(api): derive media reference counts when media is read"
  ```

---

### Task 3: Embedded media in public content reads

**Files:**
- Modify: `packages/api/src/relations.ts` (`resolveRelationField`), `packages/api/src/repositories/content.ts` (`ContentRepositoryOptions`, `resolveRows`), `packages/api/src/app.ts` (`makeRepo`)
- Test: `packages/api/src/__tests__/media-reference-count.integration.test.ts` (extend)

**Interfaces:**
- Consumes: `MediaReferenceCounter` (Task 1).
- Produces: `resolveRelationField(db, rows, fieldName, rel, cache, publishedOnly = false, mediaCounter?: MediaReferenceCounter)`; `ContentRepositoryOptions.mediaCounter?: MediaReferenceCounter`. GraphQL's `dataloaders.ts` call is left without a counter (its `Media` type has no `reference_count`).

- [ ] **Step 1: Write the failing test** `it('embeds media in a public read with its derived count')`: published posts P1 and P2 both `photo: X` (insert the `base_paths` row as `relation-cardinality.fixture`'s `createFixtureTables` does); `app.request('/api/mrc-posts/<P1 slug>')` → `data.photo.reference_count` is 2 (set X's stored column to 0 first). *Rejects:* embedding the stored column. Read the response under the field's label as the public projector returns it (`photo`).
- [ ] **Step 2: Run** `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run src/__tests__/media-reference-count.integration.test.ts -t 'embeds media'` — Expected: FAIL (stored values).
- [ ] **Step 3: Implement.** In the `media` branch of `resolveRelationField`, after loading uncached rows and before caching them, when `mediaCounter` is given, `count` their ids and set each row's `reference_count`. `resolveRows` passes `options.mediaCounter` through; `makeRepo` in `app.ts` passes one counter built once in `createCmsApp` with `createMediaReferenceCounter(db, registry)`. `createMediaRepository(db, registry)` keeps building its own; a counter holds no state, so two instances cost nothing.
- [ ] **Step 4: Run** Step 2's command, then the whole file — Expected: PASS.
- [ ] **Step 5: Run** `pnpm --filter @bobbykim/manguito-cms-api lint && pnpm --filter @bobbykim/manguito-cms-api typecheck` and `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run src/__tests__/graphql.integration.test.ts src/__tests__/versioned-routes.integration.test.ts` — Expected: PASS.
- [ ] **Step 6: Commit**
  ```bash
  git add -A packages/api/src
  git commit -m "fix(api): embed media in content reads with its derived count"
  ```

---

### Task 4: Remove the stored-count bookkeeping

**Files:**
- Delete: `packages/api/src/media-references.ts`, `packages/api/src/__tests__/media-references.test.ts`
- Modify: `packages/api/src/routes/admin/content.ts`, `packages/api/src/relations.ts`, `packages/api/src/repositories/media.ts`, `packages/core/src/types.ts` (`MediaRepository`), `packages/api/src/app.ts`
- Modify tests: `packages/api/src/routes/__tests__/content.admin.test.ts`, `packages/api/src/__tests__/field-divergence.integration.test.ts`, `packages/api/src/__tests__/relation-cardinality.delete.integration.test.ts`, `packages/api/src/__tests__/relation-cardinality.write.integration.test.ts`

**Interfaces:**
- Produces: `persistParagraphField(...): Promise<void>`, `deleteParagraphField(...): Promise<void>` (same parameters); `registerAdminContentRoutes(app, registry, repos, projectors, requirePermission, db?)` (the `mediaRepo` parameter removed); `MediaRepository` without `incrementReferenceCount` / `decrementReferenceCount`.

- [ ] **Step 1: Switch the existing count tests to the API, expectations unchanged.** In both `relation-cardinality.*.integration.test.ts` files replace the SQL readers (`mediaCount` in delete, `refCount` in write) with `mediaReferenceCount(<that test's app>, id)` from Task 2's helper; drop the stored-count seeds (`insertMedia(n)` loses its argument; delete the write file's `beforeEach` that zeroes `reference_count`).
- [ ] **Step 2: Run** `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run src/__tests__/relation-cardinality.write.integration.test.ts src/__tests__/relation-cardinality.delete.integration.test.ts` — Expected: exactly one FAIL, in `'an update counts the cards it stored, and does not release the ones it replaced'`, on `expect(await refCount(media.old)).toBe(1)` receiving 0. That is the #134 remainder this work fixes: the replaced card is gone, so nothing holds `media.old`.
- [ ] **Step 2b: Update that test** to expect **0**, rename it `'an update counts the cards it stored, and releases the ones it replaced'`, and set its MUTATION comment to "count a replaced card's image" . Rewrite each MUTATION comment in the two files' media-count describe blocks to name a derived-count mutation (e.g. "count paragraph rows whose owner row is gone"). Re-run Step 2's command — Expected: PASS. In `content.admin.test.ts` delete the `describe('media reference counting — top-level image field', …)` block (it asserts only mock calls) and the two mock methods.
- [ ] **Step 3: Remove the bookkeeping.** In `content.ts`: `persistRelationFields` loses `mediaRepo` and `topLevel` and its try/catch (just the loop); delete `additionsOnly` and `releasedFromParagraphsOnly`; `deleteOwnParagraphs` returns `Promise<void>`; `deleteItemCascade` loses `mediaRepo` and the `mediaFields`/`row` target properties and every `applyMediaReferenceDelta` call (keep its delete order and paragraph cleanup); delete both `mediaFields` filters and the `topLevelMediaDelta(...)` arguments; drop the `mediaRepo` parameter of `registerAdminContentRoutes` and its argument in `app.ts`, `content.admin.test.ts` and `field-divergence.integration.test.ts`. In `relations.ts`: both paragraph functions return `void`; drop `RETURNING` from `paragraphDeleteStatements`, `stringValues`, the `added` accumulator in `collectParagraphRows`, and `paragraphMediaFields` if now unused; rewrite the module header and the `persistParagraphField` comment to justify the lock by #131 only. Remove the two methods from `MediaRepository` (core) and the repository. Delete `media-references.ts` and its test.
- [ ] **Step 4: Verify nothing still references the old machinery:** `grep -rn "MediaDelta\|media-references\|ReferenceCount\|applyMediaReferenceDelta" packages --include=*.ts --include=*.vue | grep -v node_modules | grep -v /dist/` — Expected: no output.
- [ ] **Step 5: Run** `pnpm lint && pnpm typecheck` and `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run > /tmp/claude-1000/s/015550041094/scratchpad/api-task4.log 2>&1; tail -40 /tmp/claude-1000/s/015550041094/scratchpad/api-task4.log` — Expected: PASS.
- [ ] **Step 6: Commit**
  ```bash
  git add -A packages
  git commit -m "refactor(api): stop maintaining a stored media reference count"
  ```

---

### Task 5: Docs, codegen note, changeset

**Files:**
- Create: `docs/adr/api/0014-media-reference-count-derived.md`, `.changeset/derived-media-counts.md`
- Modify: `docs/adr/api/0007-media-reference-count-per-item.md` (front matter `status: superseded by 0014`), `CONTEXT.md` ("Orphaned media", "Media reference tracking"), `packages/db/src/codegen/index.ts` (comment on the `reference_count` column)

- [ ] **Step 1: Write ADR 0014** in the style of 0013 (`status: accepted` front matter): the count is derived at read time per item from the media columns, through paragraph chains matched on `parent_type` and `parent_field`, tombstones included; why (write-side deltas drifted: #136, #137, #134; Neon HTTP cannot lock across a save); considered options (stored counter with per-item reconcile; derived plus RESTRICT FKs, split to #140); consequences (one count query per media read and per embedded-media batch; the stored column is vestigial and kept to avoid a destructive migration; the check-then-delete race remains until #140).
- [ ] **Step 2: Update** ADR 0007's status, the two `CONTEXT.md` entries (derived definition, no write-side tracking), and the codegen comment ("unused since ADR api/0014; kept so upgrading needs no destructive migration").
- [ ] **Step 3: Write the changeset:** `'@bobbykim/manguito-cms-api': patch` and `'@bobbykim/manguito-cms-core': minor`. Body: media reference counts are now computed from the content that holds each media file whenever media is read, so they no longer drift when a save leaves fields untouched, overlaps another save, or fails partway; existing wrong counts correct themselves; `MediaRepository` no longer has `incrementReferenceCount`/`decrementReferenceCount`. Leave the unreleased `.changeset/media-counts-partial-save.md` (from #139) in place; the new note supersedes it in the same changelog.
- [ ] **Step 4: Run** `pnpm lint:plans docs/superpowers/plans/2026-12-10-derived-media-reference-count.md docs/superpowers/specs/2026-12-10-derived-media-reference-count-design.md` and the full gates `pnpm lint && pnpm build:packages && pnpm typecheck && pnpm test && pnpm smoke` — Expected: all pass.
- [ ] **Step 5: Commit**
  ```bash
  git add docs CONTEXT.md packages/db/src/codegen/index.ts .changeset/derived-media-counts.md
  git commit -m "docs(api): record the derived media reference count (ADR 0014)"
  ```
