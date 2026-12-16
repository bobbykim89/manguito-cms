# Taxonomy Collection Query Options Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Public taxonomy collections take `sort_by`, `sort_order`, `filter[...]` and `include` on REST, the taxonomy item takes `include`, GraphQL taxonomy lists take `sortBy`, `sortOrder` and `filter`, and #168 is recorded as conforming.

**Architecture:** The content list route's option checks move into one helper, `createPublicQueryParser`, that both the content and the taxonomy loops of `registerPublicContentRoutes` call with the served version's field-key map. GraphQL's taxonomy collection field gets the same args the content one has. The public OpenAPI document describes the new parameters.

**Tech Stack:** TypeScript, Hono, graphql-js, @hono/zod-openapi, Vitest against the test Postgres.

**Spec:** [docs/superpowers/specs/2026-12-15-taxonomy-collection-query-options-design.md](../specs/2026-12-15-taxonomy-collection-query-options-design.md)

## Global Constraints

- Error codes and statuses on taxonomy routes are the content route's: 400 with `INVALID_PAGINATION`, `INVALID_SORT_FIELD`, `INVALID_FILTER_FIELD` or `INVALID_INCLUDE_FIELD`, in the `{ ok: false, error: { code, message } }` envelope.
- Messages, verbatim from `registerPublicContentRoutes` today: `page must be ≥ 1 and per_page must be between 1 and 100`; `'<sort_by>' is not sortable. Allowed: <names joined by ', '>`; `sort_order must be 'asc' or 'desc'`; `'<field>' is not a valid relation field`. The filter message is `Filter field '<field>' does not exist on this content type` for content (unchanged) and `Filter field '<field>' does not exist on this taxonomy type` for taxonomy.
- Checks run in the content route's order: pagination, `sort_by`, `sort_order`, filters, include.
- Every name is checked against the served version's field-key map (`projectors[typeName]!.map`), never the current registry's.
- The existing content route tests (`routes/__tests__/content.test.ts`, `__tests__/versioned-routes.integration.test.ts`, `__tests__/field-divergence.integration.test.ts`, `__tests__/public.integration.test.ts`) pass without edits.
- api tests run from `packages/api` with `npx dotenv -e ../../.env.test -- vitest run <file>`; they need the test database (`pnpm db:test:up`).
- Commits are conventional and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Sorting a taxonomy type by `title` when it has no `title` field.** Expect 400 `INVALID_SORT_FIELD` naming `created_at, updated_at`, not a 500. Task 1's error test sends `sort_by=title` to the fixture's tag, which has no `title`.
2. **`filter[published]=false` on a taxonomy list.** Drafts must not leak: the list stays published-only and comes back empty. Task 1 tests it.
3. **An older live version.** A taxonomy field renamed since must filter and sort by the version's own label, and the current label must be refused on that version. Task 1's versioned test covers it.
4. **A GraphQL taxonomy filter on a system field (`createdAt`).** It must reach the `created_at` column, not be sent as `createdAt` and fail in SQL. Task 2 tests it.
5. **Check order after the move.** A request with both a bad page and a bad `sort_by` gets `INVALID_PAGINATION`, as content does today. Task 1 tests it on taxonomy; the unedited content tests pin content.

---

### Task 1: REST — shared query parser, taxonomy list and item options

**Files:**
- Create: `packages/api/src/routes/public-query.ts`
- Modify: `packages/api/src/routes/content.ts` (`registerPublicContentRoutes`: the content list and item routes, and the taxonomy loop)
- Test: `packages/api/src/__tests__/taxonomy-query.integration.test.ts` (new)

**Interfaces:**
- Consumes: `parsePagination`, `parseFilters`, `parseInclude`, `SORTABLE_FIELDS`, `RELATION_FIELD_TYPES` from `routes/query-params.ts`; `isColumnBacked` and `type FieldKeyMap` from `field-keys.ts`; `FilterValue`, `ParsedContentType`, `ParsedTaxonomyType` from `@bobbykim/manguito-cms-core`.
- Produces:

```ts
export type QueryError = {
  code: 'INVALID_PAGINATION' | 'INVALID_SORT_FIELD' | 'INVALID_FILTER_FIELD' | 'INVALID_INCLUDE_FIELD'
  message: string
}
export type ListQuery = {
  page: number
  per_page: number
  /** The storage column, already mapped from this version's label. */
  sort_by: string
  sort_order: 'asc' | 'desc'
  filters: Record<string, FilterValue>
  /** Registry names, as the repository's relation map is keyed. */
  include: string[]
}
export type PublicQueryParser = {
  list(url: string): { ok: true; value: ListQuery } | { ok: false; error: QueryError }
  include(url: string): { ok: true; value: string[] } | { ok: false; error: QueryError }
}
export function createPublicQueryParser(
  type: ParsedContentType | ParsedTaxonomyType,
  fieldKeys: FieldKeyMap
): PublicQueryParser
```

`list` reads `page`, `per_page`, `sort_by` (default `created_at`), `sort_order` (default `asc`), `filter[...]` and `include` from the URL's search params. It builds `includeNames`, `filterableFieldNames` and `sortableFieldNames` exactly as the content loop does today (move that code; don't rewrite its rules). The routes turn an `{ ok: false }` into `c.json({ ok: false, error }, 400)`.

**Fixture.** The tests use `makeOpenApiFixture('txq')`, `createOpenApiTables` and `seedOpenApiRows` from `openapi/__tests__/openapi.fixture.ts`. They're built through core's real parser. The tag taxonomy (`fx.names.tag`) has `name` (text), `tag_image` (image), `tag_link` (paragraph) and `related_tags` (many-to-many to itself). The seeded tags `tag-a` and `tag-b` are published and related to each other. In a `beforeEach`, set fixed timestamps: tag-a `created_at '2026-01-01'`, `updated_at '2026-03-01'`; tag-b `created_at '2026-02-01'`, `updated_at '2026-01-15'`. Copy the database lifecycle (`beforeAll` / `afterAll`, `dropOpenApiTables`) from `openapi/__tests__/response-shapes.integration.test.ts`. Build the app with `createCmsApp({ registry: fx.registry, db, storage: createLocalAdapter(), resolvers: fx.resolvers })`. The list path is `` `/api/taxonomy/${fx.names.tag}` ``.

- [ ] **Step 1: Write the failing tests** in `taxonomy-query.integration.test.ts`, `describe('public taxonomy query options')`. Each comment names its mutation:
  - `sorts a taxonomy list by sort_by and sort_order`: `?sort_by=updated_at` gives names `['tag-b', 'tag-a']`, and `?sort_order=desc` gives `['tag-b', 'tag-a']`. Mutation: the taxonomy route ignores `sort_by` and `sort_order`, so both come back `['tag-a', 'tag-b']`.
  - `filters a taxonomy list by a field`: `?filter[name]=tag-b` gives `['tag-b']`. Mutation: filters not passed to `findMany`.
  - `keeps the list published-only under filter[published]=false`: status 200 and `data` equal to `[]`. Mutation: the route drops `published_only` when a published filter is present.
  - `expands an included relation on a taxonomy list`: with `?include=related_tags`, tag-a's `related_tags[0]` is an object whose `name` is `'tag-b'`. Without `include`, it is a string (the bare id). Mutation: include not passed to `findMany`.
  - `expands an included relation on a taxonomy item`: `` GET `${list}/${ids.tagA}?include=related_tags` `` gives `data.related_tags[0].name === 'tag-b'`. Mutation: the item route calls `findOne(id)` without `include`.
  - `refuses unknown options with the content route's codes`. Assert each status and body:
    - `?sort_by=title` → 400 `{ code: 'INVALID_SORT_FIELD', message: "'title' is not sortable. Allowed: created_at, updated_at" }`;
    - `?filter[nope]=x` → 400 `INVALID_FILTER_FIELD`, `"Filter field 'nope' does not exist on this taxonomy type"`;
    - `?include=nope` on the list and on the item → 400 `INVALID_INCLUDE_FIELD`, `"'nope' is not a valid relation field"`;
    - `?page=0&sort_by=nope` → 400 `INVALID_PAGINATION`.

    Mutations: the taxonomy route ignores these params, so each answers 200; or the filter message keeps "content type".
  - `uses an older version's own label`. Use a `BakedVersionModel` with `current: 'v2'`, `live: ['v1', 'v2']`, and projections for `fx.names.tag` only. Build each version's `fields` from the tag's column-backed fields (`fx.registry.taxonomy_types[fx.names.tag]!.fields.filter(isColumnBacked)`):
    - `column_name` is the field's `db_column.column_name`;
    - `exposed_as` is `f.name`, except `name` is exposed as `'tag_name'` on v1;
    - `required` is `f.required`.

    Invariants of core's `buildProjections` (PLAN-QUALITY §4): current's projection exposes every field as `f.name`, with `required: f.required`. Assertions: `` `/api/v1/taxonomy/${fx.names.tag}?filter[tag_name]=tag-b` `` → 200 with names `['tag-b']`; `?filter[name]=tag-b` on v1 → 400 `INVALID_FILTER_FIELD`. Mutation: the parser is built from `createFieldKeyMap(type.fields)` instead of `projectors[typeName]!.map`.

- [ ] **Step 2: Run them and watch them fail.** `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/taxonomy-query.integration.test.ts`. Expected: the sort, filter, include and error tests FAIL, because the taxonomy route ignores the params. The published-only test may already pass; it pins existing behaviour.

- [ ] **Step 3: Implement `createPublicQueryParser`** in `routes/public-query.ts`, moving the content loop's `includeNames`, `translateInclude`, `filterableFieldNames`, `sortableFieldNames` and column mapping into it. Then:
  - switch the content list and item routes to the parser;
  - give the taxonomy list `findMany({ published_only: true, ...value })`;
  - give the taxonomy item `findOne(id, include)`.

  Construct each type's parser once, at registration, beside the existing `programmatic` list.

- [ ] **Step 4: Run the new file and the unedited content suites.** Same command, plus `src/routes/__tests__/content.test.ts`, `src/__tests__/versioned-routes.integration.test.ts`, `src/__tests__/field-divergence.integration.test.ts` and `src/__tests__/public.integration.test.ts`. Expected: all PASS, with no edits to those four files.

- [ ] **Step 5: Verify each new test red under its named mutation.** Apply each mutation in turn, run the file, see that test fail, and restore. At minimum check:
  - the taxonomy list without `sort_by`;
  - without filters;
  - without include;
  - the item without include;
  - the filter message saying "content type";
  - the parser built from `createFieldKeyMap(type.fields)`.

- [ ] **Step 6: Typecheck and lint.** `pnpm --filter @bobbykim/manguito-cms-api typecheck && pnpm --filter @bobbykim/manguito-cms-api lint`. Expected: clean.

- [ ] **Step 7: Commit.**

```bash
git add packages/api/src/routes/public-query.ts packages/api/src/routes/content.ts packages/api/src/__tests__/taxonomy-query.integration.test.ts
git commit -m "feat(api): taxonomy collections take sort, filter and include on REST"
```

### Task 2: GraphQL — taxonomy lists take sortBy, sortOrder and filter

**Files:**
- Modify: `packages/api/src/graphql/schema.ts` (`buildGraphQLSchema`, the taxonomy loop)
- Test: `packages/api/src/__tests__/taxonomy-query.integration.test.ts` (new `describe`)

**Interfaces:**
- Consumes: `buildSortFieldEnum(typeName, fieldKeys)`, `SortOrderEnum`, `buildFilterInputType(type, visible)` from `graphql/filters.ts`; `collectionResolver(name, nameMap, fieldKeys)` from `graphql/resolvers.ts` (unchanged; it already reads `sortBy`, `sortOrder` and `filter`).
- Produces: the taxonomy collection field's args `{ page, perPage, sortBy, sortOrder, filter? }`, matching content's. Its `nameMap` is built from `[...visible.map((v) => v.exposedAs), ...tt.system_fields.map((s) => s.name)]`, as content's is.

- [ ] **Step 1: Write the failing tests** in `describe('graphql taxonomy query options')`. Use an app built with `graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true }` and the same timestamps as Task 1. Build the query name with `collectionQueryName(fx.names.tag)` from `graphql/naming.ts`; don't hand-type it.
  - `sorts by sortBy and sortOrder`: `(sortBy: updatedAt)` gives `['tag-b', 'tag-a']`, and `(sortOrder: DESC)` gives `['tag-b', 'tag-a']`, with `errors` undefined. Mutation: the args aren't declared, so the query fails validation.
  - `filters by a field`: `(filter: { name: { eq: "tag-b" } })` gives `['tag-b']` and `meta.total` 1. Mutation: `filter` isn't declared.
  - `filters by a system field`: `(filter: { createdAt: { gt: "2026-01-15T00:00:00.000Z" } })` gives `['tag-b']`. Mutation: `nameMap` built without system fields.

- [ ] **Step 2: Run and watch them fail.** Same command as Task 1. Expected: the three GraphQL tests FAIL with validation errors (`Unknown argument`).

- [ ] **Step 3: Implement.** In the taxonomy loop of `buildGraphQLSchema`, add `sortBy`, `sortOrder` and (when `buildFilterInputType(tt, visible)` returns a type) `filter`. Pass the system-field `nameMap`, as the content loop does.

- [ ] **Step 4: Run** the file and `src/graphql/__tests__/schema.test.ts`, `src/__tests__/graphql.integration.test.ts`. Expected: PASS.

- [ ] **Step 5: Verify red under each named mutation**, then restore.

- [ ] **Step 6: Typecheck and lint** as in Task 1.

- [ ] **Step 7: Commit:** `feat(api): taxonomy GraphQL lists take sortBy, sortOrder and filter`.

### Task 3: OpenAPI — document the taxonomy query options

**Files:**
- Modify: `packages/api/src/openapi/public-document.ts` (`contentListQuery`, `includeParam`, the taxonomy loop of `buildPublicDocument`)
- Test: `packages/api/src/openapi/__tests__/public-document.test.ts`

**Interfaces:**
- Consumes: `listQueryParams(type: ParsedContentType | ParsedTaxonomyType)` from `document-parts.ts` (unchanged).
- Produces: `contentListQuery` is renamed `listQuery`. It and `includeParam` take `ParsedContentType | ParsedTaxonomyType`.

- [ ] **Step 1: Update the tests first.** In `gives each route only the query parameters its handler reads`:
  - `names(taxonomyList)` equals `['filter', 'include', 'page', 'per_page', 'sort_by', 'sort_order']`;
  - `` names(`${taxonomyList}/{id}`) `` equals `['id', 'include']`;
  - the MUTATION comment now reads: "document the taxonomy list with pagination only, as before #164".

  In `ERRORS`:
  - `[taxonomyList]` lists 400 with `['INVALID_PAGINATION', 'INVALID_SORT_FIELD', 'INVALID_FILTER_FIELD', 'INVALID_INCLUDE_FIELD']`;
  - `` [`${taxonomyList}/{id}`] `` lists 400 `['INVALID_INCLUDE_FIELD']` and 404 `['NOT_FOUND']`.

  Add an `it` asserting the taxonomy list's parameter order equals the content list's: `['page', 'per_page', 'include', 'sort_by', 'sort_order', 'filter']`. Mutation: the taxonomy list spreads `listQueryParams` before `include`.

- [ ] **Step 2: Run and watch them fail.** `cd packages/api && npx vitest run src/openapi/__tests__/public-document.test.ts`. Expected: FAIL on the taxonomy parameter and error assertions.

- [ ] **Step 3: Implement.** The taxonomy list uses `listQuery(type)` and the four 400 codes. The item uses `{ params: idParams, query: z.object({ include: includeParam(type) }) }` with 400 `['INVALID_INCLUDE_FIELD']` and 404 `['NOT_FOUND']`.

- [ ] **Step 4: Run** the file and `src/openapi/__tests__/document-parity.integration.test.ts`, `src/openapi/__tests__/response-shapes.integration.test.ts` with the dotenv prefix. Expected: PASS.

- [ ] **Step 5: Verify red** by reverting the taxonomy list to `z.object(pagination)`, then restore.

- [ ] **Step 6: Typecheck and lint** as in Task 1.

- [ ] **Step 7: Commit:** `feat(api): document the taxonomy query options in the public OpenAPI document`.

### Task 4: Docs, ADR note and changeset

**Files:**
- Modify: `docs/adr/0001-throw-vs-result-boundary.md` (Consequences)
- Modify: `docs/v2/backlog.md` (§1 taxonomy entry, §4 include entry, "Suggested order" item 1)
- Modify: `docs/v2/schema-versioning.md` ("Deferred": the "Public taxonomy collections" line)
- Modify: `docs/graphql.md` (the "Taxonomy types get `<type>s(page, perPage)`" line)
- Create: `.changeset/taxonomy-query-options-api.md`

- [ ] **Step 1: ADR 0001.** Add a Consequences bullet: the content repository's coded throws for an invalid `include`, sort or filter (`INVALID_INCLUDE_FIELD`, `INVALID_SORT_FIELD`, `INVALID_FILTER_FIELD`) are backstops behind route validation that `errorHandler` maps to a 400 envelope. Every public route validates first through `createPublicQueryParser`, and GraphQL through its enum and input types, so they conform (#168).
- [ ] **Step 2: Backlog and versioning doc.**
  - Remove the §1 taxonomy entry and the §4 include entry from the backlog.
  - Drop "Suggested order" item 1 and renumber.
  - Remove the "Public taxonomy collections" line from "Deferred".
- [ ] **Step 3: `docs/graphql.md`.** Taxonomy types get `<type>s(page, perPage, sortBy, sortOrder, filter)` and `<type>(id: ID!)`.
- [ ] **Step 4: Changeset** (`'@bobbykim/manguito-cms-api': minor`): public taxonomy collections take `sort_by`, `sort_order`, `filter[...]` and `include`; the taxonomy item takes `include`; GraphQL taxonomy lists take `sortBy`, `sortOrder` and `filter`; and the public OpenAPI document describes them.
- [ ] **Step 5: Lint the docs.** `pnpm lint:plans docs/superpowers/plans/2026-12-15-taxonomy-collection-query-options.md docs/superpowers/specs/2026-12-15-taxonomy-collection-query-options-design.md`. Expected: passes, with relative links resolving.
- [ ] **Step 6: Commit:** `docs: record taxonomy query options and the repository's conforming throws`.

### Task 5: Gates

- [ ] **Step 1: Run every CI gate.** `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`. Expected: all pass.
- [ ] **Step 2: Mark the spec implemented.** Set its Status to `Approved and implemented (branch fix/taxonomy-query-and-include-result).` and commit: `docs(spec): mark the taxonomy query options design implemented`.
