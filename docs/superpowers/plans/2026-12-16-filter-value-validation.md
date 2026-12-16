# Filter Value Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A filter value that doesn't match its column type's documented format gets a 400 `INVALID_FILTER_VALUE` naming the field and the format, on public content lists, public taxonomy lists, admin lists and GraphQL collections, instead of reaching Postgres and answering 500.

**Architecture:** One pure validator module, `packages/api/src/filter-values.ts`, checks a value against a core `DbColumnType`. `parseFilters` (REST, public and admin) and `translateFilters` (GraphQL) call it where they still hold the name the client sent, looking the type up by STORAGE column. Failures are returned as Results; routes answer them with a 400 envelope, and `collectionResolver` turns them into `codeError('INVALID_FILTER_VALUE', ...)`.

**Tech Stack:** TypeScript strict, Hono, graphql-js, Vitest 4, Postgres test database.

**Spec:** [docs/superpowers/specs/2026-12-16-filter-value-validation-design.md](../specs/2026-12-16-filter-value-validation-design.md)

## Global Constraints

- Error code: `INVALID_FILTER_VALUE`, HTTP 400.
- Message: `Filter '<field>' expects <phrase>`, where `<field>` is the name the client sent (the served version's label on REST, the camelCase name on GraphQL) and `<phrase>` is, exactly:
  - uuid: `a UUID, such as 3f2504e0-4f89-41d3-9a0c-0305e82c3301`
  - timestamp: `an ISO 8601 date or date-time, such as 2026-01-31 or 2026-01-31T09:30:00Z`
  - integer: `a whole number from -2147483648 to 2147483647`
  - decimal: `a decimal number, such as 12.5`
  - boolean: `true or false`
- Accepted string formats (spec's table; the Postgres limits were measured against the test database on 2026-12-16):
  - uuid: `isUuid` from `packages/api/src/uuid.ts` (8-4-4-4-12 hex, any case). Reuse it; don't write a second pattern.
  - timestamp: `YYYY-MM-DD`, optionally followed by `T` or a space, `HH:MM`, optional `:SS`, optional `.` plus 1–6 digits, optional `Z` or `±HH:MM`. Year 0001–9999 (Postgres rejects `0000`), month 01–12, day within that month (leap years count), hour 00–23, minute and second 00–59, offset hours 00–15 and minutes 00–59 (Postgres rejects `+16:00`).
  - integer: `^-?\d+$`, value within −2147483648..2147483647.
  - decimal: `^-?\d+(\.\d+)?$`.
  - boolean: `true` or `false`, lower case.
  - varchar, text: anything.
- Non-string values (from GraphQL, which has already typed them): a number is valid for integer when `Number.isInteger` and in range, and for decimal when `Number.isFinite`; a boolean is valid for boolean; `null` is valid for every type (an explicit GraphQL `eq: null` matches nothing today, and this change leaves that alone); varchar/text accept anything.
- Column types come from the CURRENT type definition keyed by storage column: every field with a `db_column` that has no `junction` (removed fields included), plus `system_fields` by `name` → `db_type`. A name with no type (no column) is never rejected by this check.
- Layer boundaries: api imports `DbColumnType` from `@bobbykim/manguito-cms-core`, which already exports it.
- Changesets: `@bobbykim/manguito-cms-core` minor (new `ErrorCode` member), `@bobbykim/manguito-cms-api` minor (behaviour change, with an upgrade note listing inputs that used to work: `yesterday`, `Jan 1 2026`, `yes`/`no`/`t`/`f`/`1`/`0` booleans, braced or unhyphenated uuids).
- Run api tests as `cd packages/api && npx dotenv -e ../../.env.test -- vitest run <file>`; the test setup needs `DB_URL` even for unit tests.
- The api resolves core through core's `dist`: after editing core, run `pnpm --filter @bobbykim/manguito-cms-core build` before api typecheck or tests.

## Review Focus

1. A repeated REST param with one bad value (`filter[id]=<good>&filter[id]=bad`) becomes an IN list; the bad element must still get a 400. Pinned in Task 2's refusal cases.
2. A GraphQL `in` list with one bad element must get the error, not only `eq`. Pinned in Task 3's resolver cases.
3. The admin panel's own request (`ReferenceSelect.vue` sends repeated `filter[id]` with stored uuids) must keep answering 200. Pinned in Task 2's admin test.
4. An operator REST ignores (`filter[count][foo]=x`) stays ignored (200), not a new 400. Pinned in Task 2's acceptance cases.
5. A label that differs from its column (versioned REST, and GraphQL through `columnFor`) must be typed by its column. Pinned by Task 2's versioned test and Task 3's `translateFilters` unit test.

---

### Task 1: The validator and the error code

**Files:**
- Modify: `packages/core/src/errors.ts` (add `'INVALID_FILTER_VALUE'` after `'INVALID_FILTER_OPERATOR'` in `ErrorCode`)
- Modify: `packages/api/src/middleware/error.ts` (`ERROR_STATUS_MAP`: `INVALID_FILTER_VALUE: 400`)
- Create: `packages/api/src/filter-values.ts`
- Test: `packages/api/src/__tests__/filter-values.test.ts` (new), `packages/api/src/middleware/__tests__/error.test.ts`

**Interfaces:**
- Produces (in `packages/api/src/filter-values.ts`):
  - `export type ColumnTypeOf = (column: string) => DbColumnType | undefined`
  - `export function createColumnTypeLookup(type: ParsedContentType | ParsedTaxonomyType): ColumnTypeOf`
  - `export function isValidFilterValue(columnType: DbColumnType, value: unknown): boolean`
  - `export function filterValueMessage(field: string, columnType: DbColumnType): string`

- [ ] **Step 1: Write the failing unit tests** in `packages/api/src/__tests__/filter-values.test.ts`:

```ts
// MUTATION for each row: drop the rule for that column type (accept anything),
// or loosen its pattern. Rows marked "edge" pin a Postgres limit.
const valid: Array<[DbColumnType, unknown]> = [
  ['uuid', '3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
  ['uuid', '3F2504E0-4F89-41D3-9A0C-0305E82C3301'],
  ['timestamp', '2026-01-31'],
  ['timestamp', '2024-02-29'],
  ['timestamp', '2026-01-31T09:30'],
  ['timestamp', '2026-01-31 09:30:00.123456'],
  ['timestamp', '2026-01-31T09:30:00Z'],
  ['timestamp', '2026-01-31T09:30:00-15:59'],
  ['timestamp', '0001-01-01'],
  ['integer', '-2147483648'],
  ['integer', '2147483647'],
  ['integer', 42],
  ['decimal', '-12.5'],
  ['decimal', '7'],
  ['decimal', 12.5],
  ['boolean', 'true'],
  ['boolean', false],
  ['varchar', 'anything at all'],
  ['text', ''],
  ['uuid', null],
]
const invalid: Array<[DbColumnType, unknown]> = [
  ['uuid', 'not-a-uuid'],
  ['uuid', '{3f2504e0-4f89-41d3-9a0c-0305e82c3301}'],
  ['uuid', '3f2504e04f8941d39a0c0305e82c3301'],
  ['timestamp', 'yesterday'],
  ['timestamp', 'Jan 1 2026'],
  ['timestamp', '2026-02-30'],
  ['timestamp', '2026-02-29'],
  ['timestamp', '2026-13-01'],
  ['timestamp', '0000-01-01'],
  ['timestamp', '2026-01-31T24:00'],
  ['timestamp', '2026-01-31T09:60'],
  ['timestamp', '2026-01-31T09:30:00+16:00'],
  ['timestamp', '2026-01-31T09:30:00.1234567'],
  ['integer', '1.5'],
  ['integer', '2147483648'],
  ['integer', '-2147483649'],
  ['integer', '+5'],
  ['integer', 1.5],
  ['decimal', 'abc'],
  ['decimal', '1e3'],
  ['decimal', 'NaN'],
  ['decimal', '.5'],
  ['boolean', 'yes'],
  ['boolean', 'TRUE'],
  ['boolean', '1'],
]
it.each(valid)('accepts %s %j', (t, v) => expect(isValidFilterValue(t, v)).toBe(true))
it.each(invalid)('rejects %s %j', (t, v) => expect(isValidFilterValue(t, v)).toBe(false))

it('names the field and the format', () => {
  // MUTATION: a phrase that differs from the Global Constraints copy.
  expect(filterValueMessage('created_at', 'timestamp')).toBe(
    "Filter 'created_at' expects an ISO 8601 date or date-time, such as 2026-01-31 or 2026-01-31T09:30:00Z"
  )
  expect(filterValueMessage('id', 'uuid')).toBe("Filter 'id' expects a UUID, such as 3f2504e0-4f89-41d3-9a0c-0305e82c3301")
  expect(filterValueMessage('n', 'integer')).toBe("Filter 'n' expects a whole number from -2147483648 to 2147483647")
  expect(filterValueMessage('s', 'decimal')).toBe("Filter 's' expects a decimal number, such as 12.5")
  expect(filterValueMessage('b', 'boolean')).toBe("Filter 'b' expects true or false")
})
```

Plus one `createColumnTypeLookup` test, building the type through core's real parser (`parseOrThrow` from `packages/api/src/__tests__/relation-cardinality.fixture.ts`) from a content type with a `float` field `score`, a removed `integer` field `old_count` (`removed: true`), and a many-to-many `reference` field `tags`:

```ts
// MUTATION: skipping removed fields (a pinned version may still expose one),
// keying by label instead of column, or omitting system fields.
expect(lookup('score')).toBe('decimal')
expect(lookup('old_count')).toBe('integer')
expect(lookup('created_at')).toBe('timestamp')
expect(lookup('id')).toBe('uuid')
expect(lookup('tags')).toBeUndefined() // junction-backed: no column
```

- [ ] **Step 2: Add the error-map test** to `packages/api/src/middleware/__tests__/error.test.ts`, next to "keeps the message of a deliberately coded error":

```ts
it('answers 400 for a coded INVALID_FILTER_VALUE', async () => {
  // MUTATION: no INVALID_FILTER_VALUE entry in ERROR_STATUS_MAP; it then answers 500.
  const res = await appThrowing(Object.assign(new Error("Filter 'id' expects a UUID"), { code: 'INVALID_FILTER_VALUE' })).request('/boom')
  expect(res.status).toBe(400)
})
```

- [ ] **Step 3: Run both, verify red**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/filter-values.test.ts src/middleware/__tests__/error.test.ts`
Expected: FAIL. filter-values cannot import `../filter-values`; the error test answers 500.

- [ ] **Step 4: Implement.** Add the core `ErrorCode` member and the `ERROR_STATUS_MAP` entry, then write `filter-values.ts` to the Interfaces signatures and the Global Constraints formats. Build core: `pnpm --filter @bobbykim/manguito-cms-core build`.

- [ ] **Step 5: Run, verify green, and verify each mutation red.** Re-run the Step 3 command; expect PASS. Then apply, one at a time, a lower-case-only uuid check, no day-in-month check, no offset bound, and an `includes(removed)` skip in the lookup, and confirm each turns a named row red. Revert each.

- [ ] **Step 6: Gates.** Run `pnpm --filter @bobbykim/manguito-cms-core typecheck`, `pnpm --filter @bobbykim/manguito-cms-api typecheck` and `pnpm --filter @bobbykim/manguito-cms-api lint`. Expected: each exits 0. Check exit codes, not the tail of the output.

- [ ] **Step 7: Commit**

```bash
git add packages/core/src/errors.ts packages/api/src/middleware/error.ts packages/api/src/filter-values.ts packages/api/src/__tests__/filter-values.test.ts packages/api/src/middleware/__tests__/error.test.ts
git commit -m "feat(api): add a filter value validator and the INVALID_FILTER_VALUE code"
```

---

### Task 2: REST lists refuse a malformed value

**Files:**
- Modify: `packages/api/src/routes/query-params.ts` (`parseFilters`)
- Modify: `packages/api/src/routes/public-query.ts` (`createPublicQueryParser`, `QueryError['code']`)
- Modify: `packages/api/src/routes/admin/content.ts` (`parseListQuery` and its two callers, content and taxonomy loops)
- Modify: `packages/api/src/openapi/document-parts.ts` (`listQueryParams` filter description), `packages/api/src/openapi/public-document.ts` (both list 400 arrays), `packages/api/src/openapi/admin-document.ts` (`LIST_400`)
- Test: `packages/api/src/__tests__/filter-values.integration.test.ts` (new), `packages/api/src/openapi/__tests__/public-document.test.ts`, `packages/api/src/openapi/__tests__/admin-document.test.ts`

**Interfaces:**
- Consumes: `ColumnTypeOf`, `createColumnTypeLookup`, `isValidFilterValue`, `filterValueMessage` (Task 1).
- Produces: `parseFilters(url, validFields, columnFor?, columnTypeOf?: ColumnTypeOf)` returning
  `{ ok: true; filters } | { ok: false; invalidField: string } | { ok: false; invalidValue: { field: string; columnType: DbColumnType } }`.
  The value check runs on each raw string as it is read, typed by `columnTypeOf(storageKey)`, with `field` set to the label from the URL. An operator `parseFilters` already skips (`continue`) is skipped before any value check.

- [ ] **Step 1: Write the failing integration test** `packages/api/src/__tests__/filter-values.integration.test.ts`. Its own fixture, built through core's real parser (`parseOrThrow`, `tableSql` from `relation-cardinality.fixture.ts`, `buildSchemaRegistry` with `{ base_paths: [] }` and `testParsedSchema.roles`, as `makeOpenApiFixture` does), so no producer invariants are hand-modelled:
  - taxonomy `taxonomy--fv_tag`: `name` text/plain, required.
  - content `content--fv_item`, `default_base_path: 'fv-items'`, `only_one: false`, one tab with: `title` text/plain required; `count` integer; `score` float; `featured` boolean; `starts_on` date; `owner` reference → the tag, `rel: 'one-to-one'`; all but `title` `required: false`.
  - Seed: base path `fv-items`; tag `tag-a` (published); item slug `one`, published, title `One`, count 3, score 4.5, featured true, starts_on `2026-01-31`, owner tag-a. `afterAll` drops both tables and deletes the base path.

  Tests:

```ts
it('refuses a value that cannot fit its column on a public content list', async () => {
  // MUTATION: parseFilters checks names only. Each request then reaches
  // Postgres and answers 500 INTERNAL_ERROR.
  const cases: Array<[string, string]> = [
    ['filter[id]=not-a-uuid', msg('id', 'uuid')],
    [`filter[id]=${itemId}&filter[id]=bad`, msg('id', 'uuid')],          // Review Focus 1
    ['filter[owner]=tag-a', msg('owner', 'uuid')],
    ['filter[count]=1.5', msg('count', 'integer')],
    ['filter[count]=99999999999', msg('count', 'integer')],
    ['filter[score]=abc', msg('score', 'decimal')],
    ['filter[featured]=yes', msg('featured', 'boolean')],
    ['filter[starts_on]=2026-02-30', msg('starts_on', 'timestamp')],
    ['filter[created_at][gt]=yesterday', msg('created_at', 'timestamp')],
  ]
  for (const [query, message] of cases) {
    const { status, body } = await get(`/api/fv-items?${query}`)
    expect({ query, status, error: body.error }).toEqual({ query, status: 400, error: { code: 'INVALID_FILTER_VALUE', message } })
  }
})
```

  `msg` is `filterValueMessage` imported from `../filter-values`.

```ts
it('finds the row with a value in each documented format', async () => {
  // Proves each message's suggested format clears the error (AGENTS.md).
  // MUTATION: a lower-case-only uuid check, no space separator, no offset,
  // or a 400 for an ignored operator.
  const queries = [
    `filter[id]=${itemId.toUpperCase()}`,
    `filter[owner]=${tagId}`,
    'filter[count]=3',
    'filter[count][gte]=-2147483648',
    'filter[score]=4.5',
    'filter[featured]=true',
    'filter[starts_on]=2026-01-31',
    'filter[starts_on][gte]=2026-01-31 00:00:00',
    'filter[created_at][gt]=2020-01-01T00:00:00Z',
    'filter[created_at][lt]=2099-01-01T00:00:00.123456+05:00',
    'filter[count][foo]=x',                                             // Review Focus 4
  ]
  for (const query of queries) {
    const { status, body } = await get(`/api/fv-items?${query}`)
    expect({ query, status, slugs: body.data.map((r) => r['slug']) }).toEqual({ query, status: 200, slugs: ['one'] })
  }
})

it('refuses a malformed value on a public taxonomy list', async () => {
  // MUTATION: the taxonomy route builds its parser without a column-type lookup.
  const { status, body } = await get('/api/taxonomy/taxonomy--fv_tag?filter[id]=nope')
  expect({ status, error: body.error }).toEqual({ status: 400, error: { code: 'INVALID_FILTER_VALUE', message: msg('id', 'uuid') } })
})

it('refuses a malformed value on admin lists and keeps the panel’s own request working', async () => {
  // MUTATION: parseListQuery passes no column-type lookup to parseFilters.
  // Uses authenticatedRequest(app, 'admin', 'GET', path) from test-utils.
  // /admin/api/content/content--fv_item?filter[count]=1.5           → 400 INVALID_FILTER_VALUE, msg('count', 'integer')
  // /admin/api/taxonomy/taxonomy--fv_tag?filter[created_at][lt]=soon → 400 INVALID_FILTER_VALUE, msg('created_at', 'timestamp')
  // /admin/api/content/content--fv_item?filter[id]=<itemId>&filter[id]=<tagId> → 200, one row (Review Focus 3)
})

it("types an older version's own label by its column", async () => {
  // MUTATION: the lookup is keyed by label, so `item_count` has no type and
  // 1.5 reaches Postgres (500).
  // BakedVersionModel built as in taxonomy-query.integration.test.ts ("uses an
  // older version's own label"): current 'v2', live ['v1', 'v2']; each
  // projection lists the item's column-backed fields (isColumnBacked) with
  // column_name, exposed_as and required: f.required. Invariant of core's
  // buildProjections (PLAN-QUALITY §4): current exposes every field as
  // f.name. v1 differs only in exposing `count` as `item_count`.
  // GET /api/v1/fv-items?filter[item_count]=1.5 → 400, msg('item_count', 'integer')
  // GET /api/v1/fv-items?filter[item_count]=3   → 200, slugs ['one']
})
```

  Add `'INVALID_FILTER_VALUE'` to the expected 400 arrays in `public-document.test.ts` (content list and taxonomy list) and to `LIST_400` in `admin-document.test.ts` (keep that one sorted).

- [ ] **Step 2: Run, verify red**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/filter-values.integration.test.ts src/openapi/__tests__/public-document.test.ts src/openapi/__tests__/admin-document.test.ts`
Expected: FAIL. The refusal cases answer 500 `INTERNAL_ERROR`, except `filter[featured]=yes` and `created_at[gt]=yesterday`, which Postgres accepts and so answer 200. The acceptance test passes already. That's expected: it pins the fix, not the bug. The document tests miss the new code.

- [ ] **Step 3: Implement.** In order:
  1. Extend `parseFilters` per Interfaces.
  2. In `createPublicQueryParser`, build `createColumnTypeLookup(type)` once, pass it as `columnTypeOf`, and map `invalidValue` to `{ code: 'INVALID_FILTER_VALUE', message: filterValueMessage(field, columnType) }`. Add the code to `QueryError['code']`.
  3. Do the same in `parseListQuery`: a new `columnTypeOf: ColumnTypeOf` parameter, which both callers pass as `createColumnTypeLookup(contentType)` / `createColumnTypeLookup(taxonomyType)`.
  4. Add `INVALID_FILTER_VALUE` to the 400 arrays in `public-document.ts` and `LIST_400` in `admin-document.ts`.
  5. Extend the `filter` description in `listQueryParams` with one sentence naming the formats: `Values must fit the field: a UUID for ids and references, an ISO 8601 date or date-time for dates, a whole number for integers, a decimal number for floats, true or false for booleans.`

- [ ] **Step 4: Run, verify green.** Same command; expect PASS. Then also run `src/routes/__tests__/query-params.test.ts`, `src/routes/__tests__/content.admin.test.ts`, `src/__tests__/taxonomy-query.integration.test.ts` and `src/__tests__/versioned-routes.integration.test.ts`; expect PASS (existing `invalidField` behaviour).

- [ ] **Step 5: Verify mutations red.** One at a time:
  - drop `columnTypeOf` from the public parser's `parseFilters` call (the content and taxonomy refusal tests go red);
  - drop it from `parseListQuery` (the admin test goes red);
  - key the lookup by label (`columnTypeOf(field)` instead of `storageKey`; the versioned test goes red).

  Revert each.

- [ ] **Step 6: Gates.** `pnpm --filter @bobbykim/manguito-cms-api typecheck` and `pnpm --filter @bobbykim/manguito-cms-api lint`, both exit 0.

- [ ] **Step 7: Commit**

```bash
git add packages/api/src/routes packages/api/src/openapi packages/api/src/__tests__/filter-values.integration.test.ts
git commit -m "fix(api): answer 400 for a REST filter value that can't fit its column"
```

---

### Task 3: GraphQL collections refuse a malformed value

**Files:**
- Modify: `packages/api/src/graphql/filters.ts` (`translateFilters`)
- Modify: `packages/api/src/graphql/resolvers.ts` (`collectionResolver`)
- Modify: `packages/api/src/graphql/schema.ts` (both `collectionResolver(...)` calls: content `ct`, taxonomy `tt`)
- Modify: `docs/graphql.md` (filter section and the error-codes paragraph)
- Test: `packages/api/src/graphql/__tests__/filters.test.ts`, `packages/api/src/__tests__/filter-values.integration.test.ts`

**Interfaces:**
- Consumes: Task 1's exports.
- Produces:
  - `translateFilters(input, nameMap, columnFor?, columnTypeOf?: ColumnTypeOf)` returning `{ ok: true; value: Record<string, FilterValue> } | { ok: false; error: { field: string; columnType: DbColumnType } }`. `field` is the GraphQL name (`gqlField`). Only the values it emits are checked: `eq`, every `in` element, and each range operand.
  - `collectionResolver(typeName, nameMap, fieldKeys?, columnTypeOf?: ColumnTypeOf)`. On a failure it throws `codeError('INVALID_FILTER_VALUE', filterValueMessage(error.field, error.columnType))` after the pagination checks and before `repo.findMany`.

- [ ] **Step 1: Write the failing tests.**
  - Update the existing three `translateFilters` tests to expect `{ ok: true, value: <old expectation> }`.
  - Add a unit test:

```ts
it('types a value by its storage column and names the GraphQL field', () => {
  // MUTATION: typing by label. `title` has no type, so 'x' would pass. Review Focus 5.
  const nameMap = { toSchema: (g: string) => g }
  const columnFor = (label: string) => (label === 'title' ? 'blog_title' : undefined)
  const typeOf = (column: string) => (column === 'blog_title' ? 'integer' as const : undefined)
  expect(translateFilters({ title: { eq: 'x' } }, nameMap, columnFor, typeOf)).toEqual({
    ok: false,
    error: { field: 'title', columnType: 'integer' },
  })
  expect(translateFilters({ title: { eq: null } }, nameMap, columnFor, typeOf)).toMatchObject({ ok: true })
})
```

  - In the integration file, add a GraphQL describe with an app built with `graphql: { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true }` and the field `collectionQueryName('content--fv_item')`:

```ts
it('refuses a malformed value with INVALID_FILTER_VALUE', async () => {
  // MUTATION: collectionResolver ignores translateFilters' failure, or
  // schema.ts passes no column-type lookup. The query then fails in SQL as INTERNAL_ERROR.
  const cases: Array<[string, string]> = [
    ['id: { eq: "x" }', msg('id', 'uuid')],
    ['owner: { in: ["bad"] }', msg('owner', 'uuid')],                   // Review Focus 2
    ['startsOn: { gt: "2026-02-30" }', msg('startsOn', 'timestamp')],
    ['createdAt: { lt: "yesterday" }', msg('createdAt', 'timestamp')],
  ]
  // each: body.errors[0] toMatchObject { message, extensions: { code: 'INVALID_FILTER_VALUE' } }
  // and the taxonomy collection: `id: { eq: "x" }` → same code, msg('id', 'uuid')
})

it('finds the row with a documented value', async () => {
  // Proves the suggested formats clear the error.
  // id: { eq: "<itemId upper-cased>" }, owner: { eq: "<tagId>" },
  // startsOn: { gte: "2026-01-31 00:00:00" }, createdAt: { gt: "2020-01-01T00:00:00Z" }
  // → errors undefined, data titles ['One']
})
```

- [ ] **Step 2: Run, verify red**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/graphql/__tests__/filters.test.ts src/__tests__/filter-values.integration.test.ts`
Expected: FAIL. The unit tests get a bare map, not a Result. The integration cases get `INTERNAL_ERROR`, except `createdAt: { lt: "yesterday" }`, which Postgres accepts and so answers without an error.

- [ ] **Step 3: Implement** per Interfaces. `schema.ts` passes `createColumnTypeLookup(ct)` and `createColumnTypeLookup(tt)`. In `docs/graphql.md`:
  - add `INVALID_FILTER_VALUE` to the codes paragraph ("Invalid arguments come back as GraphQL errors ...");
  - add one line after the `filter` bullet: IDs and references take a UUID, dates take an ISO 8601 date or date-time, booleans take true or false.

- [ ] **Step 4: Run, verify green.** Same command, PASS. Also run `src/graphql/__tests__/schema.test.ts`, `src/__tests__/graphql.integration.test.ts` and `src/__tests__/taxonomy-query.integration.test.ts`; expect PASS.

- [ ] **Step 5: Verify mutations red.** One at a time:
  - the resolver uses `.value` without checking `ok` (cast);
  - `schema.ts` omits the lookup for the taxonomy collection only (the taxonomy case goes red);
  - `translateFilters` checks `eq` only (the `in` case goes red).

  Revert each.

- [ ] **Step 6: Gates.** `pnpm --filter @bobbykim/manguito-cms-api typecheck` and `pnpm --filter @bobbykim/manguito-cms-api lint`, both exit 0.

- [ ] **Step 7: Commit**

```bash
git add packages/api/src/graphql docs/graphql.md packages/api/src/__tests__/filter-values.integration.test.ts
git commit -m "fix(api): refuse a GraphQL filter value that can't fit its column"
```

---

### Task 4: Changesets and full gates

**Files:**
- Create: `.changeset/filter-value-validation-core.md` (`'@bobbykim/manguito-cms-core': minor`: adds the `INVALID_FILTER_VALUE` error code)
- Create: `.changeset/filter-value-validation-api.md` (`'@bobbykim/manguito-cms-api': minor`: fix #173 summary, plus an **Upgrade note** listing the inputs that used to work and now get a 400, quoted from Global Constraints)
- Modify: `docs/superpowers/specs/2026-12-16-filter-value-validation-design.md` (Status: `Approved and implemented (branch fix/filter-value-validation).`)

- [ ] **Step 1: Write both changesets and update the spec status.** (`docs/v2/backlog.md` does not list #173, checked 2026-12-16, so it needs no edit.)

- [ ] **Step 2: Full gates from the repo root.**

Run: `pnpm lint && pnpm build:packages && pnpm typecheck && pnpm test && pnpm smoke`
Expected: every command exits 0.

- [ ] **Step 3: Commit**

```bash
git add .changeset docs
git commit -m "docs(changeset): note strict filter values and INVALID_FILTER_VALUE"
```
