# Programmatic Cache Size Limit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bound the programmatic field cache to a configurable number of
entries, evicting the least recently used.

**Architecture:** core resolves and checks `programmatic.cache.max_entries`
(default 10,000) in one exported helper that `defineConfig` and
`createCmsApp` both call. `createProgrammaticResolver` takes the number and
keeps its existing `Map` in least-recently-used order. The CLI passes the
config's value to `createCmsApp` the way it passes `rateLimit`.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`), Vitest,
Hono, pnpm/Turborepo, Changesets.

**Spec:** [docs/superpowers/specs/2026-12-22-programmatic-cache-size-limit-design.md](../specs/2026-12-22-programmatic-cache-size-limit-design.md)

## Global Constraints

- Default `max_entries`: `10_000`, across every programmatic field together.
- `max_entries: 0` turns caching off: nothing is looked up or stored.
- Refused: any value that isn't a whole number of 0 or more (negative,
  fractional, `NaN`, `Infinity`). The message names
  `programmatic.cache.max_entries` and the value given, and says a whole number
  of 0 or more is expected.
- Eviction is least recently used, written in place on the existing `Map`. No
  new dependency.
- An invalid value is a fatal setup error: `throw` is correct (ADR 0001).
- core imports nothing from api, db, admin or cli.
- Every task runs all gates before its commit: `pnpm lint`,
  `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`.

## Review Focus

1. **An expired entry stored again** must not evict another entry: the store
   deletes the key before setting it, so the map doesn't count it twice.
   Pinned in Task 2.
2. **Batch resolvers** store through the same `store` helper as per-item
   resolvers, so a list larger than `max_entries` must stay within the limit.
   Pinned in Task 2.
3. **GraphQL shares the cache.** `createCmsApp` passes its one
   `programmaticResolver` to `createGraphQLHandler`, so REST and GraphQL count
   against one limit. Traced, not tested: there is one call to
   `createProgrammaticResolver` in `packages/api/src/app.ts`.
4. **Records without an `id`** are never cached (`cacheKey` returns null) and
   so never count. Unchanged by this plan; no new test.
5. **The default reaches apps that never set it.** `createProgrammaticResolver`
   called with no option uses the same default. Pinned in Task 2.

---

### Task 1: core — the setting, its default and its check

**Files:**
- Modify: `packages/core/src/config/types.ts` (`ProgrammaticConfig`,
  `ResolvedProgrammaticConfig`)
- Modify: `packages/core/src/config/defineConfig.ts`
- Modify: `packages/core/src/index.ts` (exports)
- Test: `packages/core/src/config/__tests__/defineConfig.test.ts`
- Create: `.changeset/programmatic-cache-limit-core.md`

**Interfaces:**
- Produces, exported from `@bobbykim/manguito-cms-core`:
  - `type ProgrammaticCacheConfig = { max_entries?: number }`
  - `type ResolvedProgrammaticCacheConfig = { max_entries: number }`
  - `const DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES = 10_000`
  - `function resolveProgrammaticCache(cache: ProgrammaticCacheConfig | undefined): ResolvedProgrammaticCacheConfig`
    — fills the default; throws `Error` with the refusal message on an
    invalid value.
  - `ProgrammaticConfig` gains `cache?: ProgrammaticCacheConfig`;
    `ResolvedProgrammaticConfig` gains `cache: ResolvedProgrammaticCacheConfig`.

- [ ] **Step 1: Write the failing tests** in `defineConfig.test.ts`, inside
  the existing `describe('defineConfig — programmatic config', ...)`, using the
  file's `minimalConfig`. Also update its two existing tests, which assert
  `toEqual({ dir: ... })`, to expect `cache: { max_entries: 10_000 }` as well.

```ts
it('defaults programmatic.cache.max_entries to 10_000', () => {
  // MUTATION: leave the default unset; the cache is then unbounded.
  expect(defineConfig(minimalConfig()).programmatic.cache).toEqual({ max_entries: 10_000 })
})

it('keeps a given max_entries, including 0', () => {
  // These are the values the refusal message asks for: following it clears the error.
  for (const max_entries of [0, 10]) {
    expect(defineConfig(minimalConfig({ programmatic: { cache: { max_entries } } })).programmatic.cache)
      .toEqual({ max_entries })
  }
})

it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
  'refuses max_entries %s, naming the setting and the value',
  (max_entries) => {
    // MUTATION: no check; defineConfig returns the bad value.
    const run = () => defineConfig(minimalConfig({ programmatic: { cache: { max_entries } } }))
    expect(run).toThrow('programmatic.cache.max_entries')
    expect(run).toThrow(String(max_entries))
  },
)
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/core && npx vitest run src/config/__tests__/defineConfig.test.ts`
Expected: the new tests and the two updated ones fail; `cache` is undefined.

- [ ] **Step 3: Implement.** Add the types to `types.ts`. In
  `defineConfig.ts`, export `DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES` and
  `resolveProgrammaticCache`, and have `defineConfig` return
  `programmatic: { dir: ..., cache: resolveProgrammaticCache(config.programmatic?.cache) }`.
  Use `Number.isInteger(n) && n >= 0` for the check. Message:
  `` `programmatic.cache.max_entries must be a whole number of 0 or more; got ${String(n)}.` ``
  Export the two types, the constant and the function from `src/index.ts`.

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/core && npx vitest run src/config/__tests__/defineConfig.test.ts`
Expected: PASS.

- [ ] **Step 5: Verify red under the mutations.** Temporarily return
  `config.programmatic?.cache ?? {}` unchecked from `resolveProgrammaticCache`:
  the default test and every `refuses` case fail. Restore.

- [ ] **Step 6: Changeset** `.changeset/programmatic-cache-limit-core.md`,
  `'@bobbykim/manguito-cms-core': minor`: `defineConfig` accepts
  `programmatic.cache.max_entries` (default 10,000) and refuses a value that
  isn't a whole number of 0 or more; `resolveProgrammaticCache` and
  `DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES` are exported.

- [ ] **Step 7: Gates, then commit.** Run all five gates. The api still
  passes: it reads nothing new yet.

```bash
git add packages/core .changeset/programmatic-cache-limit-core.md
git commit -m "feat(core): add programmatic.cache.max_entries to the config"
```

---

### Task 2: api — least-recently-used eviction and the `createCmsApp` option

**Files:**
- Modify: `packages/api/src/programmatic/resolve.ts` (`createProgrammaticResolver`)
- Modify: `packages/api/src/app.ts` (`createCmsApp` options and its
  `createProgrammaticResolver` call)
- Test: `packages/api/src/programmatic/__tests__/resolve.test.ts`
- Test: `packages/api/src/__tests__/app.test.ts`
- Create: `packages/api/src/__tests__/programmatic-cache.integration.test.ts`
- Create: `.changeset/programmatic-cache-limit-api.md`

**Interfaces:**
- Consumes: `resolveProgrammaticCache`, `DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES`,
  `ProgrammaticCacheConfig` (Task 1).
- Produces:
  - `createProgrammaticResolver(resolvers, options?: { onError?: (message: string) => void; maxEntries?: number })`.
    `maxEntries` defaults to `DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES`. It
    trusts its caller to pass a checked number.
  - `createCmsApp` options gain `programmatic?: { cache?: ProgrammaticCacheConfig }`,
    resolved with `resolveProgrammaticCache` (so an invalid value throws)
    and passed on as `maxEntries`.

- [ ] **Step 1: Write the failing resolver tests** in a new
  `describe('createProgrammaticResolver — cache size limit', ...)` in
  `resolve.test.ts`. Use the file's `programmaticField`, `mapOf` and `SCHEMA`,
  and a counting resolver with `cache: { ttl: 60 }`. Count calls per id with a
  `vi.fn((ctx) => ctx.get('id'))`.

```ts
it('evicts once the limit is reached', async () => {
  // MUTATION: no eviction; A stays cached and resolves once.
  // resolve: A, B, C, then A again with maxEntries 2 → A ran twice
})

it('evicts the least recently used entry, not the oldest', async () => {
  // MUTATION: don't move a hit to the newest end; A is evicted instead of B.
  // maxEntries 2: A, B, A (hit), C, then A and B → A ran once, B twice
})

it('counts every field against one limit', async () => {
  // MUTATION: a separate limit per field.
  // two cached fields on SCHEMA, maxEntries 2: item 1 then item 2 then item 1 →
  // both of item 1's resolvers ran twice
})

it('caches nothing with maxEntries 0', async () => {
  // MUTATION: treat 0 as "no limit".
  // ttl 60, maxEntries 0: two reads of item 1 → resolver ran twice
})

it('defaults to DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES', async () => {
  // Review Focus #5. MUTATION: default to no limit.
  // no maxEntries option: read ids 0..DEFAULT (DEFAULT + 1 items), then id 0 →
  // id 0 ran twice; then read id DEFAULT → it ran once (still cached)
})

it('does not evict another entry when an expired entry is stored again', async () => {
  // Review Focus #1. MUTATION: evict before setting whenever
  // `cache.size >= maxEntries`, without checking whether the key is already
  // there. Re-storing Q then evicts P.
  // Two schemas: P is SCHEMA's field with ttl 60, Q is 'content--other''s
  // field with ttl 1. maxEntries 2: read P for item 1, then Q for item 1;
  // advance Date.now by 2 s (vi.spyOn(Date, 'now')); read Q (expired,
  // stored again), then P → P's resolver ran once
})

it('keeps a batch resolver within the limit', async () => {
  // Review Focus #2. MUTATION: skip the eviction in the batch path.
  // batch field with cache ttl 60, maxEntries 2: resolveField(SCHEMA, 'x', recs(a, b, c), 'list'),
  // then resolveField for record 1 alone → fetch was called again with record 1
})
```

Write each body as its comment states; the comment's final clause is the
assertion.

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/programmatic/__tests__/resolve.test.ts`
Expected: every new test fails except "does not evict another entry when an
expired entry is stored again", which passes already: with no limit nothing is
evicted. It guards the mutation it names.

- [ ] **Step 3: Implement the eviction** in `createProgrammaticResolver`:
  - read `maxEntries` from options, defaulting to
    `DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES`;
  - in `resolveField`'s lookup loop, when `maxEntries === 0` treat every
    record as a miss; on a live hit, `cache.delete(key)` then
    `cache.set(key, hit)`;
  - in `store`, return early when `maxEntries === 0`; otherwise
    `cache.delete(key)`, `cache.set(...)`, then while
    `cache.size > maxEntries` delete `cache.keys().next().value`.

- [ ] **Step 4: Run them and see them pass**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/programmatic/__tests__/resolve.test.ts`
Expected: PASS.

- [ ] **Step 5: Verify red under each named mutation** (no move on hit; no
  delete before set in `store`; no eviction loop; `0` treated as unlimited;
  default `Infinity`). Each fails at least the test that names it. Restore.

- [ ] **Step 6: Write the failing `createCmsApp` tests.**

In `app.test.ts`, beside the existing `createCmsApp` option tests, using its
`mockStorage`, `mockRegistry` and `mockDb`:

```ts
it('refuses an invalid programmatic.cache.max_entries, and accepts 0', () => {
  // MUTATION: pass options.programmatic.cache through without resolveProgrammaticCache.
  const build = (max_entries: number) => () =>
    createCmsApp({ storage: mockStorage, registry: mockRegistry, db: mockDb, programmatic: { cache: { max_entries } } })
  expect(build(-1)).toThrow('programmatic.cache.max_entries')
  expect(build(0)).not.toThrow()
})
```

New `programmatic-cache.integration.test.ts`, following
`taxonomy-query.integration.test.ts`'s setup (`getTestDb`, `seedRoleUsers`,
`makeOpenApiFixture`, `createOpenApiTables`, `seedOpenApiRows`,
`dropOpenApiTables` from `../openapi/__tests__/openapi.fixture`). Replace
`fx.resolvers`' `reading_time` entry with one that has `cache: { ttl: 60 }`
and counts its calls. Read `/api/${fx.basePath}/${ids.postSlug}` twice:

```ts
it('applies programmatic.cache.max_entries from createCmsApp', async () => {
  // MUTATION: createCmsApp doesn't pass maxEntries to createProgrammaticResolver.
  // programmatic: { cache: { max_entries: 0 } } → reading_time ran twice
})

it('caches by default when the option is not given', async () => {
  // MUTATION: createCmsApp resolves a missing option to 0.
  // no programmatic option → reading_time ran once
})
```

- [ ] **Step 7: Run them and see them fail**

Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/app.test.ts src/__tests__/programmatic-cache.integration.test.ts`
Expected: the refusal test and the max-entries-0 test fail; the default test
passes already (it guards the wiring, not the old behaviour).

- [ ] **Step 8: Implement.** Add `programmatic?: { cache?: ProgrammaticCacheConfig }`
  to `createCmsApp`'s options type, and call
  `createProgrammaticResolver(resolverMap, { maxEntries: resolveProgrammaticCache(options.programmatic?.cache).max_entries })`.

- [ ] **Step 9: Run them and see them pass**, then verify red under the
  mutation each names. Restore.

- [ ] **Step 10: Changeset** `.changeset/programmatic-cache-limit-api.md`,
  `'@bobbykim/manguito-cms-api': minor`: the programmatic field cache keeps at
  most `programmatic.cache.max_entries` entries (default 10,000), dropping the
  least recently used; `0` turns caching off; `createCmsApp` takes
  `programmatic: { cache: { max_entries } }` and refuses an invalid value at
  startup.

- [ ] **Step 11: Gates, then commit.**

```bash
git add packages/api .changeset/programmatic-cache-limit-api.md
git commit -m "feat(api): bound the programmatic field cache, least recently used first"
```

---

### Task 3: cli — pass the setting to `createCmsApp`

**Files:**
- Modify: `packages/cli/src/codegen/server-entries.ts` (`appSetup()`)
- Modify: `packages/cli/src/commands/dev.ts` (the startup `createCmsApp` call
  and the reload one)
- Test: `packages/cli/tests/server-entries.test.ts`
- Test: `packages/cli/tests/dev.test.ts`
- Create: `.changeset/programmatic-cache-limit-cli.md`

**Interfaces:**
- Consumes: `createCmsApp`'s `programmatic` option (Task 2);
  `ResolvedProgrammaticConfig.cache` (Task 1), always present on a config
  `defineConfig` returned.

- [ ] **Step 1: Write the failing tests.**

In `server-entries.test.ts`, `describe('appSetup codegen', ...)`:

```ts
it('threads config.programmatic.cache into the generated createCmsApp call', () => {
  // MUTATION: leave it out of appSetup(); built servers then always use the default.
  expect(appSetup()).toContain('programmatic: { cache: config.programmatic.cache },')
})
```

In `dev.test.ts`, beside `'forwards config.api.rateLimit to createCmsApp'`:

```ts
it('forwards config.programmatic.cache to createCmsApp at startup and on reload', async () => {
  // MUTATION: pass it in only one of the two createCmsApp calls.
  // MOCK_CONFIG with
  //   programmatic: { dir: './src/programmatic', cache: { max_entries: 5 } },
  // watchOneSchemaEdit(), runDev, wait for '✔ Schema updated\n' as the
  // reload test does → both createCmsApp calls received
  // expect.objectContaining({ programmatic: { cache: { max_entries: 5 } } })
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd packages/cli && npx vitest run tests/server-entries.test.ts tests/dev.test.ts`
Expected: the two new tests fail.

- [ ] **Step 3: Implement.** Add
  `programmatic: { cache: config.programmatic.cache },` to the generated
  `createCmsApp({...})` in `appSetup()`, and the same property to both
  `createCmsApp` calls in `dev.ts`.

- [ ] **Step 4: Run them and see them pass**, then verify red with the
  startup call's property removed (dev test) and with the `appSetup()` line
  removed (codegen test). Restore.

- [ ] **Step 5: Changeset** `.changeset/programmatic-cache-limit-cli.md`,
  `'@bobbykim/manguito-cms-cli': patch`: `manguito dev` and the servers
  `manguito build` generates pass `programmatic.cache` to the app. An invalid
  value stops `build`, `dev` and `validate` when the config loads (it is
  `defineConfig`'s error).

- [ ] **Step 6: Gates, then commit.**

```bash
git add packages/cli .changeset/programmatic-cache-limit-cli.md
git commit -m "feat(cli): pass programmatic.cache to the app"
```

---

### Task 4: docs

**Files:**
- Modify: `docs/programmatic-fields.md` ("Caching" and "Limitations (v1)")
- Modify: `docs/configuration.md` (new `programmatic` section)
- Modify: `docs/v2/backlog.md`

- [ ] **Step 1: `programmatic-fields.md`.** In "Caching", after the paragraph
  on the in-process cache, say the cache holds at most
  `programmatic.cache.max_entries` entries across all fields (default
  10,000), drops the least recently used first, and that `0` turns caching
  off; link `configuration.md#programmatic`. In "Limitations (v1)", change the
  last bullet to "The cache is per-process and not shared across instances."

- [ ] **Step 2: `configuration.md`.** Add a section for `programmatic`
  after the `schema` section, headed the same way, with a snippet
  `programmatic: { dir: './src/programmatic', cache: { max_entries: 10_000 } }`
  and two bullets: `dir` (where resolver modules live, default
  `'./src/programmatic'`) and `cache.max_entries` (the rules from Global
  Constraints, and that an invalid value stops `build`, `dev` and `validate`).

- [ ] **Step 3: `backlog.md`.** Remove the "A size-bounded cache" bullet and
  Suggested order's item 1, renumbering the rest.

- [ ] **Step 4: Gates, then commit.**

```bash
git add docs/programmatic-fields.md docs/configuration.md docs/v2/backlog.md
git commit -m "docs: document the programmatic cache size limit"
```
