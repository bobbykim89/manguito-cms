# Derived media reference count — design

Fixes #136 and #137. Supersedes [ADR api/0007](../../adr/api/0007-media-reference-count-per-item.md)'s *mechanism* (the per-item meaning stays). The race it leaves open is #140.

## Intent

`media.reference_count` decides whether an admin may delete a media file: `DELETE /admin/api/media/:id` returns 409 `MEDIA_IN_USE` while it is above 0, the media library's Orphaned tab lists media at 0 (and offers bulk delete), and the media detail page enables Delete only at 0. Every media field's foreign key is `ON DELETE SET NULL` (`buildMediaField` in `packages/core/src/registry/fieldTypeRegistry.ts`), so the database does not refuse a delete. When the count reads 0 for media an item still shows, the delete goes through and the item's image silently disappears.

Today the count is a stored integer that every content write adjusts by a delta (`packages/api/src/media-references.ts`). Deltas keep drifting:

- **#136** — a save computes its delta from only the fields in the request body, so media the item still holds in an untouched field can be released (count too low) or added twice (too high).
- **#137** — the PATCH handlers read `existing` with `repo.findOne(id)`, then `repo.update`, unlocked; two overlapping updates both release the old id.
- **#134 remainder** — since PR #139 a failed save applies only additions, so counts there can stay too high.
- The Neon HTTP driver cannot hold a lock across the several steps of a save, so a stored counter cannot be reconciled race-free on that driver.

Each fix so far has closed one path and exposed the next. The decision (the user's, 2026-12-10): **stop storing the count and derive it from the media columns when it is read.** Nothing stored means nothing to drift.

## Goals

- `reference_count` in every media response equals the number of distinct **items** (content or taxonomy rows) that hold the media id, directly or through any depth of paragraphs. Same meaning as ADR api/0007.
- The 409 check, the `orphaned` filter, and the detail page all read the derived value, with no change to their code paths beyond where the value comes from.
- Existing wrong counts in deployed databases are corrected by the change itself, with no backfill.
- One count query per media read, and one per media batch in a content read (not one per media item, not one per table).

## Non-goals

- **Closing the check-then-delete race** (a save adding the image between the 409 check and the delete). That is #140 (media FKs `ON DELETE RESTRICT`).
- **Dropping the `reference_count` column.** See "The column" below.
- **Indexes on media columns.** Media FK columns are not indexed today. CMS-scale tables make sequential scans acceptable; revisit if a project reports slow media pages.
- Any admin UI change. The admin reads `reference_count` from the API as before.

## Anti-goals

- Changing the response shape. `reference_count: number` stays on `MediaItem` in public and admin responses and in the OpenAPI `MediaItem` schema (`mediaItemSchema` in `packages/api/src/openapi/field-schemas.ts`); public API consumers see no new or missing field.
- Changing the meaning to per-slot. One item holding an id in a top-level field and in two paragraphs counts 1.
- Counting content that is gone. A paragraph row whose ancestor chain ends at an item that no longer exists does not hold its media (paragraph `parent_id` has no FK, so such rows can survive a delete that failed partway).

## Approaches considered

1. **Keep the stored counter; reconcile per item after each save** by reading everything the item holds. Fixes #136; #137 only partly, because Neon HTTP cannot lock across the save's steps. Keeps all the delta machinery.
2. **Derive the count at read time (chosen).** One registry-built query counts distinct owning items per media id. Removes the delta machinery; fixes #136, #137, the #134 remainder and the Neon case together. Cost: a query across every table with a media column on media reads.
3. **Option 2 plus `ON DELETE RESTRICT` on media FKs.** Also closes the check-then-delete race, at the cost of a migration in every project and a core registry change. Filed separately as #140.

## Design

### Definition

For media id `m`, `reference_count(m)` is the number of distinct `(table, id)` pairs `I` such that `I` is a row of a content-type or taxonomy-type table and either:

- some media column of `I` equals `m`; or
- some media column of a paragraph row `P` equals `m`, and following `P`'s `parent_type`/`parent_id` up through paragraph tables reaches `I`, where **every link in the chain is through a paragraph field its parent's type still declares**: the pair (`parent_type`, `parent_field`) names a table in the registry and a `paragraph` field on that table's type (a tombstoned paragraph field on a content or taxonomy type counts). Rows left behind when a paragraph field was deleted from a schema outright are shown by no API version and editable by no one, so they do not hold media. *(Claude's call, from the "counting content that is gone" anti-goal.)*

"Media column" means the `db_column.column_name` of every field whose `field_type` is `image`, `video` or `file`, **including tombstoned fields** (`removed: true`). A tombstone keeps its column and older API versions still serve it (docs/v2/schema-versioning.md), so media in it is still shown.

Paragraph rows record `parent_type` as the parent's table name, for both top-level parents (`ownerTable` passed to `persistParagraphField`) and nested ones (`collectParagraphRows` passes the paragraph table name). That makes the chain walkable in SQL.

### The query

A new module, `packages/api/src/media-usage.ts`, builds the SQL from the `SchemaRegistry` (pure functions; no db access). Shape, for one media-id predicate:

```sql
WITH RECURSIVE
refs(media_id, tbl, id) AS (
  -- one SELECT per media column of each content/taxonomy table
  SELECT "hero", 'blog_post', id FROM "blog_post" WHERE "hero" = ANY($ids)
  UNION ALL
  -- one SELECT per media column of each paragraph table: start at the parent
  SELECT "card_image", parent_type, parent_id FROM "para_card" WHERE "card_image" = ANY($ids)
  ...
),
up(media_id, tbl, id) AS (
  SELECT media_id, tbl, id FROM refs
  UNION
  SELECT up.media_id, p.parent_type, p.parent_id
  FROM up JOIN (
    SELECT 'para_card' AS tbl, id, parent_type, parent_id FROM "para_card"
    UNION ALL ...
  ) p ON p.tbl = up.tbl AND p.id = up.id
)
-- keep only chains that end at an existing top-level row
SELECT media_id, COUNT(*) FROM (
  SELECT DISTINCT media_id, tbl, id FROM up
  WHERE (tbl = 'blog_post' AND id IN (SELECT id FROM "blog_post")) OR ...
) roots GROUP BY media_id
```

The exact SQL is the builder's; the constraints are:

- Two forms: **counts for a list of ids** (predicate pushed into each `refs` branch) and **the set of referenced ids** (no predicate, used by the orphaned filter as `id NOT IN (…)` or `NOT EXISTS`).
- Identifiers quoted the way `relations.ts` does (`quoteIdent`); table names come from the registry, never from requests.
- A registry with no media columns at all yields counts of 0 and an orphaned filter that matches every media row, without emitting invalid SQL (an empty `UNION`).
- Paragraph tables shared by several parents are handled by `parent_type`, not by assuming one owner.

### Repository

- `createMediaRepository(db, registry)` (was `(db)`); `app.ts` passes the registry it already has.
- `findOne`, `findMany` and `update` return `reference_count` from the derived query: one query for the page's ids (or the single id), merged into the rows. The stored column's value is never returned. `update` matters because the admin media detail page replaces its item with the alt-text PATCH response (`MediaDetailView.vue`), so a stale value there would re-enable Delete on in-use media.
- `findMany({ orphaned: true })` filters with the referenced-ids form, for both the `COUNT(*)` and the page query, so pagination totals match.
- `create` stops writing `reference_count` (the column default covers it).
- `incrementReferenceCount` and `decrementReferenceCount` are removed from the repository and from the `MediaRepository` interface in `packages/core/src/types.ts`.

### Embedded media in content responses

Public content reads embed full media objects: `resolveRelationField` in `packages/api/src/relations.ts` loads them with `SELECT * FROM "media" WHERE id IN (…)` and caches them per request, and `mediaItemSchema()` (a `strictObject` requiring `reference_count`) describes them on the public surface. These objects also carry the derived count (the user's decision, 2026-12-10): after the batch of media rows loads, one count query for exactly those ids fills `reference_count` before the rows enter the cache. So a content response that embeds media costs one extra query per media batch, scoped by `= ANY(ids)` in each branch; a response with no media costs nothing extra. Whatever programmatic resolvers receive as media comes from the same objects.

The count builder therefore needs to be reachable from `relations.ts` as well as the media repository: export it from `media-usage.ts` as a function that takes `db`, the registry and a list of ids, and returns a `Map<string, number>` (ids with no references map to 0). `resolveRelationField` takes no registry today, and the GraphQL dataloader calls it too; GraphQL's `Media` type does not expose `reference_count`, so GraphQL reads need not pay for the query. How the counter reaches `resolveRelationField` (a new optional parameter, or a counter closed over the registry and passed in) is the builder's call.

### What goes away

- `packages/api/src/media-references.ts` and its unit test (`MediaDelta`, `topLevelMediaDelta`, `mergeMediaDeltas`, `applyMediaReferenceDelta`).
- In `packages/api/src/routes/admin/content.ts`: the `topLevel` parameter and the `committed`/`additionsOnly` logic of `persistRelationFields`, `additionsOnly`, `releasedFromParagraphsOnly`, the delta in `deleteItemCascade`, the `mediaFields` filters used only for deltas, and the `mediaRepo` argument wherever it was only for counts.
- `persistParagraphField` and `deleteParagraphField` in `packages/api/src/relations.ts` stop returning a `MediaDelta`. **Their per-field lock and single transaction stay**: they also keep two overlapping saves from leaving rows from both (#131). Comments that justify the lock by media release are rewritten to cite #131 only.

`content.ts` must still delete an item's paragraph rows on item delete (`deleteItemCascade`); only its count bookkeeping goes.

### The column

`reference_count` stays in the generated `media` table (`packages/db/src/codegen/index.ts`) and in test DDL, unread and unwritten. Removing it would make every project's next migration a `DROP COLUMN`, which the migration scanner (`scanMigrationSql` in `packages/db/src/migrations/scanner.ts`) flags as destructive and asks the user to confirm, for no user benefit in a patch. A comment in codegen says it is unused and why it remains. A follow-up issue proposes dropping it in the next breaking release. *(Builder's call recorded: Claude's, open to the user's correction.)*

### Docs

- New ADR `docs/adr/api/0014-media-reference-count-derived.md`: the count is derived at read time, per item; why (drift, Neon locking); the column is vestigial; #140 closes the remaining race. ADR 0007's status becomes `superseded by 0014`, its per-item meaning carried into 0014.
- `CONTEXT.md` "Orphaned media" and "Media reference tracking" entries updated to the derived definition.
- Changeset: `@bobbykim/manguito-cms-api` patch (fixes #136, #137); `@bobbykim/manguito-cms-core` minor (an exported interface loses two methods).

## Testing

Integration tests against the real test DB (both are needed because the bugs are about stored state):

- **#136, each example from the issue**, asserting `reference_count` via `GET /admin/api/media/:id` and the 409 from `DELETE`:
  - photo `X` + card image `X`, then `PATCH {cards: []}` → count 1, delete refused. *Rejects:* any count built from the request body alone.
  - same item, `PATCH {photo: null}` with no `cards` key → count 1.
  - photo `X`, `PATCH {cards: [{card_image: X}]}` → count 1, not 2. *Rejects:* per-slot counting.
- **#137**: two items use `Y`; two concurrent PATCHes of one item setting its photo to `X` and `Z` → `Y`'s count is 1 afterwards. *Rejects:* any count adjusted from a pre-update read.
- **Drift is self-healing**: set the stored column to a wrong value directly in SQL; the API still reports the derived count. *Rejects:* returning the stored column.
- **Nested paragraphs**: media held only in a nested paragraph counts for the top-level item. *Rejects:* stopping the walk at one level.
- **Dead chain**: a paragraph row whose top-level item was deleted directly in SQL does not count. *Rejects:* counting `refs` without the existence check.
- **Embedded media**: a public content read (`GET` of an item whose image is also held by a second item) embeds the media with `reference_count: 2`, and a newly uploaded media embedded in one item shows 1. *Rejects:* embedding the stored column.
- **Tombstoned media field** still counts.
- **Paragraph field deleted from the schema**: rows under a `parent_field` the parent type no longer declares do not count. *Rejects:* walking `parent_type`/`parent_id` without checking `parent_field`.
- **Alt-text PATCH response** carries the derived count. *Rejects:* `update` returning `RETURNING *` unchanged.
- **Orphaned filter**: `GET /admin/api/media?orphaned=true` lists exactly the media with derived count 0, and `meta.total` matches.
- **Taxonomy** owner counts the same as content.
- Unit tests for the SQL builder in `media-usage.ts`, including the registry with no media columns.

Existing tests that set `reference_count` in SQL to simulate in-use media, or assert counts produced by the delta path, are rewritten to create real references. The #134 failed-save tests (`relation-cardinality.write.integration.test.ts`, `relation-cardinality.delete.integration.test.ts`) keep their row-state assertions; their count assertions now hold because the count reflects what committed.

## Left to the builder

- The exact SQL text and whether to inline or `UNION ALL` columns per table.
- How `findMany` merges counts into rows (one extra query is acceptable).
- Naming inside `media-usage.ts`.
- Which existing tests need rewriting (grep for `reference_count` and `ReferenceCount`).
