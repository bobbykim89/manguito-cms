# Programmatic fields: declared types and batch resolvers — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A programmatic field can declare its value's shape with zod, which GraphQL exposes as a real type and OpenAPI documents. It can also declare a batch resolver that serves a whole list with one upstream call, matched to items by a key pair. GraphQL honours `on_list`.

**Architecture:** Core's `programmaticField` gains `returns` (a zod schema) and `batch` options; the per-item resolver becomes optional. The api's `createProgrammaticResolver` gains one primitive, `resolveField`, that resolves one field for N records (cache, then batch or a per-item pool, then `returns` validation). REST's existing `resolveItem`/`resolveList` and a new per-request GraphQL DataLoader both build on it. GraphQL builds object types from `returns`, and a Yoga plugin attaches `extensions.warnings` for fields a list query selected without `on_list`.

**Tech Stack:** TypeScript, zod 4.4 (`_zod.def` introspection), graphql 16, graphql-yoga, dataloader, Hono, @hono/zod-openapi, Vitest.

**Spec:** [docs/superpowers/specs/2026-12-13-programmatic-typed-batch-design.md](../specs/2026-12-13-programmatic-typed-batch-design.md)

## Global Constraints

- Layer rule: core imports nothing from db/api/admin/cli; api imports from core and db only; the `.` entry of api never statically imports anything under `packages/api/src/graphql/` (ADR api/0006).
- No new dependency in core. `z` is re-exported from core's existing `zod` dependency.
- Startup checks that fail the whole app throw from `validateResolverBindings` (fatal setup, ADR 0001). GraphQL-only checks throw from `buildGraphQLSchema`, where `createCmsApp` already turns them into a per-endpoint 500.
- Every error message that suggests a fix has a test that applies the fix and shows the error clears (AGENTS.md).
- A failed, timed-out, unmatched or invalid value is `fallback` (default `null`), logged through the resolver's `onError`, and never cached.
- Only `z.int32()` maps to GraphQL `Int`; every other `z.number()` form maps to `Float`.
- Allowed `match.field`: `id`; `slug` on content types; schema fields whose `field_type` is `text/plain`, `integer`, `float` or `enum`.
- Keys compare as `String(a) === String(b)`. First duplicate upstream key wins. A `null`/`undefined` match value gets `fallback`.
- Warning code: `PROGRAMMATIC_NOT_ON_LIST`. Warnings go in the response's `extensions.warnings`, one per `<GraphQLType>.<graphqlField>` per response.
- Run api tests with: `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run <file>` (DB-backed tests need `pnpm db:test:up`). Core and cli: `cd packages/<pkg> && pnpm exec vitest run <file>`.
- Gates before each commit that touches code: `pnpm lint`, `pnpm typecheck`, and the tests the task names. Before the branch is done: `pnpm lint && pnpm build:packages && pnpm typecheck && pnpm test && pnpm smoke`.
- Commits: `type(scope): subject`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Batch `fetch` returns something that isn't an array** (e.g. the whole `{ ok, data }` body by mistake). Expected: treated as a batch failure (every record gets `fallback`, one log line), never a crash. Pinned in Task 2.
2. **The same record twice in one GraphQL list** (DataLoader keys are parent rows; two rows with the same `id`). Expected: both get the value; `fetch` still called once. Pinned in Task 6.
3. **A `returns` schema that strips or coerces** (`z.object` drops unknown keys). Expected: the response carries zod's parsed output, so REST and GraphQL agree. Pinned in Task 2.
4. **An existing per-item-only field with `on_list: true` in a GraphQL list of more than 10 items.** Expected: at most 10 resolver calls in flight. Pinned in Task 6.
5. **A versioned GraphQL endpoint (`/graphql/v1`) with a typed field.** Expected: the same object type name on every version and no collision error from building the type twice. Pinned in Task 5.

---

### Task 1: Authoring API in core

**Files:**
- Modify: `packages/core/src/programmatic/defineProgrammaticField.ts`
- Modify: `packages/core/src/index.ts` (exports)
- Test: `packages/core/src/programmatic/__tests__/defineProgrammaticField.test.ts`

**Interfaces:**
- Produces (exported from core's root):
  ```ts
  export { z } from 'zod'

  export type BatchRecord = Readonly<Record<string, unknown>>
  export type BatchOptions<T> = {
    fetch: (records: readonly BatchRecord[]) => readonly unknown[] | Promise<readonly unknown[]>
    match: { field: string; key: string }
    map?: (upstream: Record<string, unknown>, ctx: ResolverContext) => T | null | Promise<T | null>
  }
  export type Resolver<T = JsonValue> = (ctx: ResolverContext) => T | null | Promise<T | null>
  export type ProgrammaticFieldOptions<T = JsonValue> = {
    schema: string; field: string
    cache?: { ttl: number }; on_list?: boolean; fallback?: T | null; timeout?: number
    returns?: z.ZodType<T>
    batch?: BatchOptions<T>
  }
  // Stored, non-generic form every other package reads.
  export type ProgrammaticFieldDefinition = Omit<ProgrammaticFieldOptions<unknown>, 'returns' | 'batch'> & {
    readonly __manguito_programmatic: true
    returns?: z.ZodType
    batch?: BatchOptions<unknown>
    resolve?: Resolver<unknown>
  }
  ```
- `programmaticField` overloads:
  1. `<S extends z.ZodType>(options: ProgrammaticFieldOptions<z.output<S>> & { returns: S; batch: BatchOptions<z.output<S>> }, resolve?: Resolver<z.output<S>>)`
  2. `<S extends z.ZodType>(options: ProgrammaticFieldOptions<z.output<S>> & { returns: S }, resolve: Resolver<z.output<S>>)`
  3. `(options: ProgrammaticFieldOptions & { batch: BatchOptions<JsonValue> }, resolve?: Resolver)`
  4. `(options: ProgrammaticFieldOptions, resolve: Resolver)` (today's form)
  All return `ProgrammaticFieldDefinition`. The body is today's spread; `resolve` is omitted from the object when undefined (`exactOptionalPropertyTypes`).

- [ ] **Step 1: Write the failing tests** in `defineProgrammaticField.test.ts`, added to the existing `describe('programmaticField')`:
  - `it('carries returns and batch on the definition')`: build with `returns: z.object({ id: z.string() })` and `batch: { fetch: () => [], match: { field: 'ext_id', key: 'id' } }` and no resolver. Assert `def.returns` is the same schema object, `def.batch!.match` equals `{ field: 'ext_id', key: 'id' }`, and `'resolve' in def` is `false`.
  - `it('types the resolver return from returns')`: write two calls, the second under `// @ts-expect-error`: `programmaticField({ schema: 's', field: 'f', returns: z.object({ n: z.number() }) }, () => ({ n: 1 }))` compiles, and the same with `() => ({ n: 'x' })` must not. Also `// @ts-expect-error` on `programmaticField({ schema: 's', field: 'f' })` (neither resolver nor batch).
  - `it('re-exports z from the package root')`: `import { z as rootZ } from '../../index'` and assert `rootZ.int32` is a function.
  Mutations rejected: dropping `returns`/`batch` from the spread; making `resolve` required (the batch-only call fails typecheck); a single loose signature (the `@ts-expect-error` lines become unused errors).
- [ ] **Step 2: Run to verify red.** `cd packages/core && pnpm exec vitest run src/programmatic/__tests__/defineProgrammaticField.test.ts` → FAIL; `pnpm --filter @bobbykim/manguito-cms-core typecheck` → errors on the new calls.
- [ ] **Step 3: Implement** the types and overloads above in `defineProgrammaticField.ts`; add `z`, `BatchOptions`, `BatchRecord` to `packages/core/src/index.ts` next to the existing `programmaticField` export.
- [ ] **Step 4: Run to verify green.** Same commands → PASS, no type errors. Also `pnpm typecheck` at the root. Existing call sites (`apps/sandbox/src/programmatic/blog-summary.ts`, api tests building definitions as object literals with `resolve`) must compile unchanged.
- [ ] **Step 5: Commit** `feat(core): typed returns and batch options for programmatic fields`.

---

### Task 2: Resolution engine (`resolveField`) and REST

**Files:**
- Modify: `packages/api/src/programmatic/resolve.ts`
- Test: `packages/api/src/programmatic/__tests__/resolve.test.ts`, `packages/api/src/routes/__tests__/content.programmatic.test.ts`

**Interfaces:**
- Consumes: Task 1's `ProgrammaticFieldDefinition`, `BatchOptions`.
- Produces, on the object `createProgrammaticResolver` returns (keep `resolveItem`, `resolveList`, `hasSchema` with today's signatures):
  ```ts
  // Values aligned to `records`. Never rejects.
  resolveField(schema: string, field: string, records: readonly Record<string, unknown>[], mode: 'item' | 'list'): Promise<unknown[]>
  definition(schema: string, field: string): ProgrammaticFieldDefinition | undefined
  ```

**Rules `resolveField` implements** (from the spec; one place, used by every caller):
- Uses batch iff `def.batch && (mode === 'list' || !def.resolve)`; otherwise the per-item resolver under `runPool` at `LIST_CONCURRENCY`.
- Cache first (key `schema::field::id`, as today): hits are served and left out of `fetch`'s `records`; if all hit, `fetch` is not called.
- Batch: one `fetch(misses)` under `withTimeout(def.timeout ?? DEFAULT_TIMEOUT_MS)`. Rejection, timeout, or a non-array result → every miss gets `fallback`, one `onError` line naming `schema::field` and the miss count. Index the result by `String(upstream[match.key])`, first wins (skip entries that are not objects). For each miss: match value `record[match.field]`; `null`/`undefined` or no hit → `fallback`; hit → `map ? map(hit, ctx) : hit`. A `map` throw affects only that record.
- Validation: when `def.returns`, each non-fallback value goes through `def.returns.safeParse`; failure → `fallback` + `onError`; success → `data` (the parsed output).
- Only successful, matched, validated values are cached.
- `resolveItem(schema, row)` = for each def of the schema, `resolveField(schema, def.field, [row], 'item')`. `resolveList(schema, rows)` = for each `on_list` def, `resolveField(schema, def.field, rows, 'list')`. Output shape unchanged.

- [ ] **Step 1: Write the failing unit tests** in a new `describe('resolveField')` in `resolve.test.ts`, using a counting `fetch` stub (no network):
  - `it('calls batch fetch once for a list and matches by key')`: 3 records `{ id, ext: 'a'|'b'|'c' }`, upstream `[{_id:'c'},{_id:'a'}]` (out of order, `b` missing), `match: { field: 'ext', key: '_id' }`, `fallback: 'none'`. Expect values `[{_id:'a'}, 'none', {_id:'c'}]` and `fetch` called once with all 3 records. *Rejects:* per-item fetch; index-aligned instead of key-matched.
  - `it('matches a numeric record value to a string upstream key')`: record `ext: 12345`, upstream `_id: '12345'` → matched. *Rejects:* `===` without `String()`.
  - `it('uses the per-item resolver for a single item when both exist')` and `it('calls fetch with one record for a batch-only single item')`. *Rejects:* wrong mode rule.
  - `it('gives every record fallback when fetch rejects, times out, or returns a non-array')`: three cases, each asserting all values equal `fallback` and `onError` called once. *Rejects:* per-record logging; a crash on `{ data: [] }`.
  - `it('isolates a map throw to its own record')`. *Rejects:* map errors failing the batch.
  - `it('returns zod parsed output and falls back on a failed parse')`: `returns: z.object({ id: z.string() })`; upstream `{ id: 'a', extra: 1 }` → value `{ id: 'a' }` (stripped); upstream `{ id: 1 }` → `fallback`. *Rejects:* returning the raw value; passing invalid values through.
  - `it('serves cache hits without passing them to fetch, and never caches fallback')`: `cache: { ttl: 60 }`; first call caches `a`, `b` unmatched; second call's `fetch` receives only `b`. *Rejects:* refetching hits; caching the fallback.
  - `it('caps per-item list resolution at 10 in flight')`: 25 records with a resolver that tracks concurrent calls. Max observed is 10. *Rejects:* `Promise.all` over all rows.
- [ ] **Step 2: Write the failing REST test** in `content.programmatic.test.ts`, following its existing fixture setup: add a batch field with `on_list: true` and a counting `fetch` to the suite's resolver map, then `it('resolves a batch field on a list with one fetch')` lists the type and asserts each item's value and `fetch` called once. *Rejects:* `resolveList` bypassing `resolveField`.
- [ ] **Step 3: Run to verify red.** `cd packages/api && pnpm exec dotenv -e ../../.env.test -- vitest run src/programmatic/__tests__/resolve.test.ts src/routes/__tests__/content.programmatic.test.ts` → the new tests FAIL.
- [ ] **Step 4: Implement** `resolveField` and `definition`, then re-express `resolveItem`/`resolveList` on it. Keep `runOne`, `withTimeout`, `runPool`.
- [ ] **Step 5: Run to verify green**, plus the whole existing `resolve.test.ts` and `content.programmatic.test.ts` (today's behaviour must hold). Then `pnpm lint` and `pnpm typecheck`.
- [ ] **Step 6: Commit** `feat(api): batch resolution and returns validation for programmatic fields`.

---

### Task 3: Startup validation and the CLI loader

**Files:**
- Modify: `packages/api/src/programmatic/resolve.ts` (`validateResolverBindings`)
- Modify: `packages/cli/src/utils/programmatic-loader.ts` (`isProgrammaticFieldDefinition`)
- Test: `packages/api/src/programmatic/__tests__/resolve.test.ts`, `packages/cli/src/utils/__tests__/programmatic-loader.test.ts`

**Interfaces:**
- Consumes: Task 1's definition type.
- Produces: no new exports. `validateResolverBindings(registry, resolvers)` keeps its signature and its single thrown `Error` listing all problems (today's `lines` pattern), with new sections.

New checks, each listing `schema::field` and the fix in its section:

| Problem | Fix line in the message |
|---|---|
| neither `resolve` nor `batch.fetch` is a function | `pass a resolver function or a batch option` |
| `batch` without a string `match.field` and `match.key` | `set batch.match: { field, key }` |
| `match.field` not allowed (see Global Constraints) | `match on id, slug, or a text/plain, integer, float or enum field` |
| `fallback` is not `null`/`undefined` and fails `returns.safeParse` | `make fallback satisfy returns, or set it to null` |

- [ ] **Step 1: Write the failing tests** in `describe('validateResolverBindings')`, extending its registry with a `text/plain` field `ext_id`, an `image` field `hero`, and a second programmatic field. For each row of the table, two tests: one where the bad definition throws with a message matching the field key and the fix text, and one where the same definition with **that fix applied** does not throw. Include: `match.field: 'id'` passes; `match.field: 'slug'` passes on a content type; `match.field: 'hero'` throws; matching on another programmatic field throws. *Rejects:* any check missing, or a fix that does not clear its error (AGENTS.md rule).
- [ ] **Step 2: Write the failing CLI test** in `programmatic-loader.test.ts`, using its existing temp-dir pattern: a resolver file that default-exports `programmaticField({ schema, field, batch: { fetch: () => [], match: { field: 'id', key: 'id' } } })` loads into the map under `resolverKey(schema, field)`. *Rejects:* the guard still requiring `resolve`.
- [ ] **Step 3: Run to verify red** (api command from Global Constraints; `cd packages/cli && pnpm exec vitest run src/utils/__tests__/programmatic-loader.test.ts`).
- [ ] **Step 4: Implement.** In `isProgrammaticFieldDefinition`, accept `typeof resolve === 'function'` **or** `typeof batch?.fetch === 'function'`. In `validateResolverBindings`, walk `registry.content_types` and `registry.taxonomy_types` as today, and check each resolver against its schema's fields.
- [ ] **Step 5: Run to verify green**, then `pnpm lint` and `pnpm typecheck`.
- [ ] **Step 6: Commit** `feat(api,cli): validate batch and returns options at startup`.

---

### Task 4: OpenAPI uses `returns`

**Files:**
- Modify: `packages/api/src/openapi/document-parts.ts` (`DocumentInput`), `packages/api/src/openapi/field-schemas.ts` (`fieldSchema`, `fieldEntries`, `typeSchema`), `packages/api/src/openapi/public-document.ts` (thread the input), `packages/api/src/app.ts` (pass it)
- Test: `packages/api/src/openapi/__tests__/field-schemas.test.ts` (reuse `openapi.fixture.ts`)

**Interfaces:**
- Consumes: `resolverKey`, the `resolverMap` `createCmsApp` already builds.
- Produces: `DocumentInput` gains `programmaticReturns?: ReadonlyMap<string, z.ZodType>` keyed by `resolverKey(schema, field)`. In `createCmsApp`, build it from `resolverMap` (entries whose `returns` is set) and pass it to `createOpenApiDocuments`.

- [ ] **Step 1: Write the failing test**: build the public document for a registry with a programmatic field whose `returns` is `z.object({ id: z.string(), author: z.object({ name: z.string() }) })`. Assert the field's schema in the type's component has `properties.author.properties.name.type === 'string'`, and that a programmatic field without `returns` is still an untyped schema (`{}`). *Rejects:* keeping `z.unknown()`; applying one field's `returns` to every programmatic field.
- [ ] **Step 2: Run to verify red.**
- [ ] **Step 3: Implement.** The `programmatic` case of `fieldSchema` returns `returns.nullable()` when the map has the field, else `z.unknown()`, only on the public surface (as today). `fieldEntries` keeps adding `.optional()`. `fieldSchema` needs the owning type's name; pass it from `typeSchema` through `fieldEntries`. Paragraph schemas pass none.
- [ ] **Step 4: Run to verify green**, then `pnpm lint` and `pnpm typecheck`. If the user's zod schema fails to embed under `@hono/zod-openapi` (different zod instance), report it rather than working around it. The spec relies on the `z` re-export, and Task 1 makes both sides use the same zod package.
- [ ] **Step 5: Commit** `feat(api): document programmatic returns in the public OpenAPI document`.

---

### Task 5: GraphQL types from `returns`

**Files:**
- Create: `packages/api/src/graphql/returns-type.ts`
- Modify: `packages/api/src/graphql/schema.ts` (`buildGraphQLSchema`, `outputTypeForField`), `packages/api/src/graphql/handler.ts` (pass `resolver.definition`)
- Test: `packages/api/src/graphql/__tests__/returns-type.test.ts`, `packages/api/src/graphql/__tests__/schema.test.ts`

**Interfaces:**
- Consumes: Task 2's `resolver.definition(schema, field)`; `toPascalCase`, `toCamelCase`, `isValidGraphQLName` from `naming.ts`; `DateTimeScalar` from `scalars.ts`.
- Produces:
  ```ts
  // Throws Error (schema build time) on an unsupported zod type or a key that
  // camelCases to an invalid or duplicate GraphQL name.
  export function graphqlTypeFromReturns(
    returns: z.ZodType,
    typeName: string,          // e.g. 'BlogPostExternalPost'
    fieldPath: string,         // 'content--blog_post::external_post', for messages
    registerName: (name: string) => void, // throws on collision
  ): GraphQLOutputType         // always nullable at the top level
  ```
  `buildGraphQLSchema` gains a 5th optional parameter `programmaticDefinition?: (schema: string, field: string) => ProgrammaticFieldDefinition | undefined`. `createGraphQLHandler` passes `resolver.definition`.

**Mapping** (read `schema._zod.def`; zod 4.4 shapes verified in the repo):
- `type: 'string'` → `String`, except `format: 'datetime'` → `DateTimeScalar`; `type: 'date'` → `DateTimeScalar`.
- `type: 'number'` → `Int` only when `def.format === 'int32'` (that is `z.int32()`); otherwise `Float` (`z.int()` has format `safeint`, and `z.number().int()` keeps the format in `def.checks`).
- `type: 'boolean'` → `Boolean`. `type: 'enum'` → a `GraphQLEnumType` named `<typeName>` when every `Object.values(def.entries)` passes `isValidGraphQLName`, else `String`.
- `type: 'object'` → `GraphQLObjectType` named `typeName`; each `def.shape` key becomes `toCamelCase(key)` and resolves `parent[key]`; a nested object/enum is named `typeName + toPascalCase(key)`.
- `type: 'array'` → `GraphQLList` of `def.element` (element type named `typeName`).
- `type: 'optional' | 'nullable' | 'default'` → unwrap `def.innerType`, mark nullable. Non-wrapped object members are `GraphQLNonNull`.
- `z.globalRegistry.get(schema)?.description` → the type's or field's `description`.
- Anything else → `Error`: `` `Programmatic field ${fieldPath}: zod type '${def.type}' in returns has no GraphQL equivalent. Use string, number, int32, boolean, enum, date, object or array, or remove returns to expose the field as JSON.` ``

- [ ] **Step 1: Write the failing unit tests** in `returns-type.test.ts`:
  - `it('builds a nested object type with camelCased keys')`: `z.object({ blog_id: z.string(), author: z.object({ name: z.string() }) })` → fields `blogId: String!`, `author: <T>Author!`, and `author`'s type has `name: String!`. Assert with `printType`. *Rejects:* uncamelCased keys; flattening.
  - `it('maps only z.int32() to Int')`: `int32` → `Int`; `z.int()`, `z.number().int()`, `z.number()` → `Float`. *Rejects:* the `.int()` → `Int` mapping the anti-goal forbids.
  - `it('makes optional, nullable and default members nullable')`.
  - `it('throws a fixable error for an unsupported type')`: `z.union([...])` throws a message containing the field path and `remove returns`; the same field built with no `returns` (via the schema test below) builds as `JSON`. *Rejects:* silently falling back to `JSON`.
  - `it('throws when two keys camelCase to the same name')`: `{ blog_id, blogId }` throws; renaming one clears it.
- [ ] **Step 2: Write the failing schema tests** in `schema.test.ts`: a registry with a programmatic field and a `programmaticDefinition` returning a definition with `returns` → the content type's field is typed `<Type><Field>` (nullable); without `returns` it stays `JSON`. A second registry whose type already produces that name throws a collision from the existing `registerTypeName` path. *Rejects:* ignoring the parameter; not registering generated names.
- [ ] **Step 3: Write the versioned test** in `schema.versioned.test.ts` (Review Focus 5): build the schema for two versions with the same typed field. Each builds without error and exposes the same type name. *Rejects:* a module-level name registry shared across builds.
- [ ] **Step 4: Run to verify red** (`vitest run src/graphql/__tests__/returns-type.test.ts src/graphql/__tests__/schema.test.ts src/graphql/__tests__/schema.versioned.test.ts`).
- [ ] **Step 5: Implement.** In `buildObjectType`, the programmatic branch of `outputTypeForField` calls `graphqlTypeFromReturns` when the definition has `returns`. Pass a `registerName` that uses the same `typeNameOwners` map as `registerTypeName`, scoped to one `buildGraphQLSchema` call. Memoise the built type per field so the thunk does not rebuild it.
- [ ] **Step 6: Run to verify green**, then the whole `src/graphql/__tests__` folder, `pnpm lint` and `pnpm typecheck`.
- [ ] **Step 7: Commit** `feat(api): expose programmatic returns as GraphQL types`.

---

### Task 6: GraphQL per-field resolution, `on_list`, and warnings

**Files:**
- Create: `packages/api/src/graphql/programmatic-loaders.ts`
- Modify: `packages/api/src/graphql/context.ts`, `packages/api/src/graphql/resolvers.ts` (`programmaticFieldResolver`, `singleBySlugResolver`, `singletonResolver`, `taxonomySingleResolver`), `packages/api/src/graphql/handler.ts` (context factory, warnings plugin)
- Modify (test contexts only): `packages/api/src/graphql/__tests__/handler.test.ts`, `resolvers.divergence.test.ts`, `schema.divergence.test.ts`, `schema.tombstones.test.ts`
- Test: `packages/api/src/graphql/__tests__/programmatic.test.ts` (new), `packages/api/src/__tests__/graphql.integration.test.ts`

**Interfaces:**
- Consumes: Task 2's `resolveField`, `definition`.
- Produces:
  ```ts
  // programmatic-loaders.ts
  export type ProgrammaticWarning = { code: 'PROGRAMMATIC_NOT_ON_LIST'; message: string; field: string }
  export type ProgrammaticState = {
    singleRoots: WeakSet<object>                       // rows returned by a single-item root query
    records: WeakMap<object, Promise<Record<string, unknown>>> // parent row → labelled, media-enriched record
    load(typeName: string, field: string, record: Record<string, unknown>): Promise<unknown>  // per (type, field) DataLoader
    warn(warning: ProgrammaticWarning): void           // dedupes by `field`
    warnings(): ProgrammaticWarning[]
  }
  export function createProgrammaticState(resolver: ProgrammaticResolver): ProgrammaticState
  ```
  `GraphQLContext` replaces `programmaticMemo` with `programmatic: ProgrammaticState`.

**Behaviour:**
- The three single-item root resolvers add the row they return to `ctx.programmatic.singleRoots`. Collection rows and every row reached through a relation are never added.
- `programmaticFieldResolver(typeName, schemaFieldName, mediaFieldNames, fieldKeys)` keeps its signature:
  1. If the parent is not in `singleRoots` and the definition's `on_list !== true`: call `warn` with `field` = `` `${graphqlTypeName(typeName)}.${toCamelCase(schemaFieldName)}` `` and message `` `${field} is not resolved in lists. Set on_list: true in its programmaticField to enable it.` ``, then return `null`.
  2. Otherwise build the record once per parent (the body of today's `resolveProgrammaticRow`, minus the `resolveItem` call, memoised in `records`) and return `ctx.programmatic.load(typeName, schemaFieldName, record)`.
- The DataLoader per (type, field) uses `cache: false` (records are fresh objects) and a batch function `keys => resolver.resolveField(typeName, field, keys, keys.length === 1 && <the only key's parent is a single root> ? 'item' : 'list')`. Track which records came from single roots with a `WeakSet` filled in step 2.
- Yoga plugin in `handler.ts`: `onExecute({ args })` returns `{ onExecuteDone({ result, setResult }) }`. When `args.contextValue.programmatic.warnings()` is non-empty and `result` is not an async iterable, it calls `setResult({ ...result, extensions: { ...result.extensions, warnings } })`. Add it to the `plugins` array next to `introspectionPlugin`.

- [ ] **Step 1: Update the four test files' hand-built contexts** to `programmatic: createProgrammaticState(resolver)` in place of `programmaticMemo`. Where a test calls `programmaticFieldResolver` directly on a bare row (`resolvers.divergence.test.ts`) or reaches a programmatic field through a paragraph relation (`schema.divergence.test.ts`, `schema.tombstones.test.ts`), add the row to `singleRoots` or set `on_list: true` on its definition, whichever keeps the test's original intent. Note which you chose in the commit message.
- [ ] **Step 2: Write the failing tests** in `programmatic.test.ts`, driving `createGraphQLHandler` with fake repos as `handler.test.ts` does, and a real `createProgrammaticResolver`:
  - `it('fetches a batch field once for a whole list')`: 3 rows, batch field with `on_list: true`, counting `fetch`. Assert the values and exactly 1 call. *Rejects:* per-row loading.
  - `it('fetches once when two list rows share an id')` (Review Focus 2).
  - `it('does not run an unselected programmatic field')`: two fields with counting resolvers; select one; the other's count is 0. *Rejects:* keeping `resolveItem`.
  - `it('selects inside a typed value')`: `{ posts { data { externalPost { author { name } } } } }` returns the nested name. *Rejects:* `JSON` typing or a resolver returning the wrong level.
  - `it('returns null and one warning for a list field without on_list')`: 3 rows; data has `null` thrice; `extensions.warnings` has exactly one entry with code `PROGRAMMATIC_NOT_ON_LIST` and field `Post.<field>`; `errors` is undefined. *Rejects:* resolving anyway; a warning per row; using `errors`.
  - `it('clears the warning when on_list is set')`: same query with `on_list: true` → values present, no `extensions.warnings`. (AGENTS.md fix-clears rule.)
  - `it('resolves a field without on_list on a single-item query')`: `post(slug:)` returns the value, no warning. *Rejects:* gating single roots.
  - `it('caps per-item resolution at 10 in flight in a list')` (Review Focus 4): 25 rows.
- [ ] **Step 3: Update the integration suite** `graphql.integration.test.ts`. Rename `it('resolves a programmatic field lazily as JSON')` to `it('resolves an on_list programmatic field in a list')` (its fixture has `on_list: true`; the assertion stays). Add one field to the `resolvers` map **and** to `POST.fields` with no `on_list`, then `it('returns null with a warning for a list field without on_list')` against the real DB. First run the suite once with only the field added. If any version, introspection or field-count test changes, update its expectation in this step and say so in the commit message.
- [ ] **Step 4: Run to verify red** (`vitest run src/graphql/__tests__/programmatic.test.ts src/__tests__/graphql.integration.test.ts`).
- [ ] **Step 5: Implement** `programmatic-loaders.ts`, the context change, the resolver changes and the plugin.
- [ ] **Step 6: Run to verify green**: both files above, the whole `src/graphql/__tests__` folder, then the whole api suite (`cd packages/api && pnpm test`). Then `pnpm lint` and `pnpm typecheck`.
- [ ] **Step 7: Commit** `feat(api)!: resolve programmatic fields per field in GraphQL and honour on_list`.

---

### Task 7: Docs, changesets, full gates

**Files:**
- Modify: `docs/programmatic-fields.md`, `docs/graphql.md`, `docs/v2/graphql-schema-mapping.md` (§6)
- Create: three `.changeset/*.md` files (via `pnpm changeset` or by hand, following `.changeset/config.json`)

- [ ] **Step 1: `docs/programmatic-fields.md`**. Add to the Options table `returns` and `batch`. Add sections "Declaring the value's type" and "Batch resolvers". Batch resolvers gets the spec's resolver table, the matching rules and the allowed match fields, plus a worked example against `https://manguito-page.bobbykim.dev/api/post` (`match: { field: 'external_post_id', key: '_id' }`; the response is `body.data.posts`). It also shows memoising inside `fetch` for an upstream that always returns everything. In "Read behaviour", GraphQL now honours `on_list`. Under "Failure handling", add the batch failure and validation. Remove the Limitations bullet that no longer holds.
- [ ] **Step 2: `docs/graphql.md`**. Replace "programmatic → `JSON`" with: typed from `returns`, else `JSON`. In "Programmatic fields", describe the list behaviour and `extensions.warnings`. Under §6 of `graphql-schema-mapping.md`, note that the declared return type is now built and link the spec.
- [ ] **Step 3: Changesets.**
  - core (minor): `programmaticField` accepts `returns` and `batch`, and `z` is re-exported.
  - api (minor; the packages are pre-1.0): typed programmatic fields in GraphQL and OpenAPI, and batch resolvers. **Breaking:** GraphQL list queries that select a programmatic field without `on_list: true` now return `null` with a `PROGRAMMATIC_NOT_ON_LIST` warning in `extensions.warnings`. Set `on_list: true` to keep the old behaviour.
  - cli (patch): the loader accepts batch-only definitions.
- [ ] **Step 4: Full gates**: `pnpm lint && pnpm build:packages && pnpm typecheck && pnpm test && pnpm smoke`. All pass; quote any failure verbatim rather than summarising it.
- [ ] **Step 5: `pnpm lint:plans docs/superpowers/plans/2026-12-13-programmatic-typed-batch.md`** passes (doc links).
- [ ] **Step 6: Commit** `docs(programmatic): document typed returns and batch resolvers` (with the changesets).
- [ ] **Step 7 (manual, optional, needs the sandbox's storage credentials):** add a programmatic field to a sandbox content type with a batch resolver against the test endpoint, run `pnpm --filter sandbox dev`, and query a list over REST and GraphQL. Report what you saw; do not commit sandbox changes unless asked.
