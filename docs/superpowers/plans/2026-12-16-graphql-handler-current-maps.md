# GraphQL Handler Builds Current's Maps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `createGraphQLHandler` builds current's field-key maps from its `registry` itself, so a direct call with a version projection gives programmatic resolvers the working schema's labels; the `currentFieldKeyMaps` option is removed.

**Architecture:** A new helper `createCurrentFieldKeyMaps(registry)` in `packages/api/src/field-keys.ts` builds the maps exactly as `createCmsApp` does today. `app.ts` and `graphql/handler.ts` both call it.

**Tech Stack:** TypeScript strict, graphql-yoga, Hono, Vitest 4, Postgres test database.

**Spec:** [docs/superpowers/specs/2026-12-16-graphql-handler-current-maps-design.md](../specs/2026-12-16-graphql-handler-current-maps-design.md)

## Global Constraints

- Helper signature: `export function createCurrentFieldKeyMaps(registry: SchemaRegistry): Record<string, FieldKeyMap>`. It has one entry per content, taxonomy and paragraph type, each `createFieldKeyMap(type.fields)`, keyed by the type's machine name. This is the same key space as `app.ts`'s top-level `fieldKeyMaps`.
- `createGraphQLHandler`'s `versioning` parameter loses `currentFieldKeyMaps`. Its other fields (`endpoint`, `projection`, `currentProjection`, `currentVersion`) and every other parameter are unchanged.
- Layer boundary and ADR api/0006: `field-keys.ts` is not under `graphql/`, so `app.ts` importing it keeps the `.` entry free of graphql imports.
- Changeset: `@bobbykim/manguito-cms-api` minor, with an upgrade note saying that a direct `createGraphQLHandler` caller passing `currentFieldKeyMaps` gets a TypeScript error until it deletes that property. Nothing else changes for it.
- Run api tests as `cd packages/api && npx dotenv -e ../../.env.test -- vitest run <file>`.

## Review Focus

1. A paragraph type's programmatic field on a direct-handler call must also get current's labels. The helper must cover paragraph types, which `app.ts`'s comment above `fieldKeyMaps` explains. Pinned in Task 1's helper unit test.
2. `createCmsApp` on an unversioned app (no `versions`) must serve exactly as before. Covered by the existing `graphql.integration.test.ts`, which Task 1 Step 4 runs.
3. A version that renames a field read by a resolver, through `createCmsApp`. The existing column-identity test "GraphQL: a resolver written against current works on v1" covers this; Task 1 updates its MUTATION comment.
4. A direct call with no projection at all (unversioned) must be unchanged. The current maps equal the passed maps there, and the existing `handler.test.ts` tests cover it.
5. Nothing should still import `currentFieldKeyMaps`. Task 1 Step 6 greps for it.

---

### Task 1: The helper, the handler and the test

**Files:**
- Modify: `packages/api/src/field-keys.ts` (add `createCurrentFieldKeyMaps`)
- Modify: `packages/api/src/app.ts` (the top-level `const fieldKeyMaps` becomes `createCurrentFieldKeyMaps(registry)`; drop `currentFieldKeyMaps: fieldKeyMaps,` from the `createGraphQLHandler` call)
- Modify: `packages/api/src/graphql/handler.ts` (remove the option; pass `createCurrentFieldKeyMaps(registry)` as `buildGraphQLSchema`'s fourth argument)
- Test: `packages/api/src/__tests__/column-identity.integration.test.ts`, `packages/api/src/__tests__/field-keys.test.ts`

**Interfaces:**
- Produces: `createCurrentFieldKeyMaps(registry: SchemaRegistry): Record<string, FieldKeyMap>` from `packages/api/src/field-keys.ts`.

- [ ] **Step 1: Write the failing direct-handler test.** Add it inside the `describe("column as identity — programmatic resolvers read current's labels (#4)", ...)` block of `column-identity.integration.test.ts`, after "GraphQL: a resolver written against current works on v1". It reuses that file's `PROG_REGISTRY`, `MODEL`, `RESOLVERS`, `TYPE`, `CAT_ID` and `db`. The rows come from the file's top-level `beforeEach`, which seeds `post-1`.

```ts
it('GraphQL: a direct createGraphQLHandler call on v1 gives resolvers current\'s labels (#165)', async () => {
  // MUTATION: the handler falls back to the version's own fieldKeyMaps for
  // current's (master's `?? fieldKeyMaps`). hero_url is then 'none' and
  // cat_echo 'got:undefined'.
  const surface = buildVersionSurface<unknown>({
    version: 'v1', projectionVersion: 'v1', prefix: '/api', registry: PROG_REGISTRY, model: MODEL,
    makeRepo: (_t, tableName, sortableColumns) => createDrizzleContentRepository(db, tableName, { sortableColumns }),
  })
  const handler = createGraphQLHandler(
    PROG_REGISTRY, surface.repos, surface.fieldKeyMaps, createProgrammaticResolver(RESOLVERS), db,
    { enabled: true, maxDepth: 8, maxComplexity: 1000, graphiql: false, introspection: true },
    { endpoint: '/graphql/v1', currentVersion: MODEL.current, projection: MODEL.projections['v1']!, currentProjection: MODEL.projections['v3']! }
  )
  const app = new Hono()
  app.all('/graphql/v1', handler)
  // POST '{ colidBlogs { data { heroUrl catEcho } } }' to /graphql/v1
  expect(body.errors).toBeUndefined()
  expect(rowsOf(body)[0]).toEqual({ heroUrl: 'https://x/hero.png', catEcho: `got:${CAT_ID}` })
})
```

  Imports to add: `Hono` from `hono`, `buildVersionSurface` from `../versions`, `createDrizzleContentRepository` from `../repositories/content`, `createProgrammaticResolver` from `../programmatic/resolve`, and `createGraphQLHandler` from `../graphql/handler`.

  Also update the MUTATION comment of "GraphQL: a resolver written against current works on v1" to: `MUTATION: createCurrentFieldKeyMaps builds from anything but the registry's current fields, or the handler passes its fieldKeyMaps argument in their place.`

- [ ] **Step 2: Write the failing helper unit test** in `field-keys.test.ts`:

```ts
it('createCurrentFieldKeyMaps maps every content, taxonomy and paragraph type by its current fields', () => {
  // MUTATION: leave out paragraph types (a programmatic field on a paragraph
  // then reads storage keys), or build from anything but type.fields.
  // Registry: one content type, one taxonomy type and one paragraph type, each
  // with one column-backed field whose label differs from its column (a
  // hand-built ParsedField with db_column.column_name ≠ name, as the fixtures
  // in field-keys.test-fixtures.ts do; invariant from createFieldKeyMap:
  // only isColumnBacked fields get a pair).
  const maps = createCurrentFieldKeyMaps(registry)
  expect(Object.keys(maps).sort()).toEqual([contentName, paragraphName, taxonomyName].sort())
  expect(maps[paragraphName]!.columnFor(label)).toBe(column)   // likewise for the other two
})
```

  Use `divergentTextField` from `../field-keys.test-fixtures` for the fields. Build the registry as a plain `SchemaRegistry` object literal with the three types; only `fields` is read.

- [ ] **Step 3: Run both, verify red.**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/column-identity.integration.test.ts src/__tests__/field-keys.test.ts`
Expected: FAIL. The direct-handler test gets `{ heroUrl: 'none', catEcho: 'got:undefined' }`, and `createCurrentFieldKeyMaps` is not exported.

- [ ] **Step 4: Implement** per Global Constraints. Then run the Step 3 command plus `src/graphql`, `src/__tests__/graphql.integration.test.ts` and `src/__tests__/graphql-versioned.integration.test.ts`.
Expected: PASS.

- [ ] **Step 5: Verify mutations red.** One at a time, then revert each:
  - the handler passes `fieldKeyMaps` as `buildGraphQLSchema`'s fourth argument (the direct-handler test goes red);
  - the helper skips `registry.paragraph_types` (the helper test goes red).

- [ ] **Step 6: Gates.** `command grep -rn currentFieldKeyMaps packages --include=*.ts | command grep -v dist/` prints nothing. `pnpm --filter @bobbykim/manguito-cms-api typecheck` and `pnpm --filter @bobbykim/manguito-cms-api lint` both exit 0.

- [ ] **Step 7: Commit**

```bash
git add packages/api/src
git commit -m "fix(api): build current's field-key maps inside createGraphQLHandler"
```

---

### Task 2: Docs, changeset and full gates

**Files:**
- Modify: `docs/v2/backlog.md`: remove the `### createGraphQLHandler used without createCmsApp` entry under `## 1. Gaps in existing behaviour`, and leave `Nothing open. #165 was fixed by building current's maps inside the handler.` in its place, matching §4's style. If the "Suggested order" list refers to §1, update it to match.
- Modify: `docs/v2/schema-versioning.md`: remove the `**createGraphQLHandler called directly**` bullet from `## Deferred`.
- Create: `.changeset/graphql-handler-current-maps.md` (api minor, per Global Constraints).
- Modify: the spec's Status line, to `Approved and implemented (branch fix/graphql-handler-current-maps).`

- [ ] **Step 1: Make the edits.** Then run `command grep -rn "currentFieldKeyMaps" docs/v2`. Expected: no output.

- [ ] **Step 2: Full gates from the repo root.**

Run: `pnpm lint && pnpm build:packages && pnpm typecheck && pnpm test && pnpm smoke`
Expected: every command exits 0.

- [ ] **Step 3: Commit**

```bash
git add docs .changeset
git commit -m "docs: close the createGraphQLHandler current-maps gap (#165)"
```
