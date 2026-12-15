# v2 Backlog

**Status:** Living document. Last checked against the code on 2026-12-14, after
the `-core` 0.13 / `-api` 0.11 / `-cli` 0.14 release.

Every design in this folder has been delivered. What remains is spread across
the "Deferred", "Limitations" and "Non-goals" sections of those designs and the
user guides. This page gathers it in one place. It doesn't replace the source:
each item links to where it was recorded, and taking one up still follows the
usual design → plan → implementation cycle.

When an item ships, delete it here and update the source document's limitation
or deferral note in the same pull request.

## How the items are grouped

1. **Gaps in existing behaviour** — small fixes to what ships today.
   [schema-versioning.md](schema-versioning.md#deferred) asks that each of its
   deferrals get its own design if taken up; for these, a short spec is enough.
2. **Security** — needs a design before any code.
3. **Feature candidates** — each a design of its own. Taken up when a user
   needs it, not in list order.
4. **Housekeeping** — tooling and repo hygiene.

## 1. Gaps in existing behaviour

### The CLI doesn't normalize `api.prefix`

The CLI reads `config.api.prefix ?? '/api'` (in `commands/version.ts` and
`commands/dev.ts`), while the api uses `normalizePrefix` from
[`packages/api/src/paths.ts`](../../packages/api/src/paths.ts). A config built
without `createAPIAdapter`, for example `prefix: ''`, makes `version:create` and
`version:list` print paths the server doesn't serve.

Recorded in: [schema-versioning.md, "Deferred"](schema-versioning.md#deferred). Tracked in [#162](https://github.com/bobbykim89/manguito-cms/issues/162).

### Leftover "cut" wording

Versions are now *created*, but two user-facing messages still say *cut*:

- core's version-model message "newest cut version" in
  [`packages/core/src/versions/validate.ts`](../../packages/core/src/versions/validate.ts),
  which `validate` and `build` print;
- the api's `Warning: 299` header text in
  [`packages/api/src/versions.ts`](../../packages/api/src/versions.ts).

Recorded in: [schema-versioning.md, "Deferred"](schema-versioning.md#deferred). Tracked in [#163](https://github.com/bobbykim89/manguito-cms/issues/163).

### Public taxonomy collections ignore filter, sort and include

On both REST and GraphQL, unlike content-type collections.

Recorded in: [schema-versioning.md, "Deferred"](schema-versioning.md#deferred). Tracked in [#164](https://github.com/bobbykim89/manguito-cms/issues/164).

### `createGraphQLHandler` used without `createCmsApp`

Called directly with a version projection but no `currentFieldKeyMaps`, it hands
resolvers that version's field names instead of the working schema's. Only
reachable outside `createCmsApp`.

Recorded in: [schema-versioning.md, "Deferred"](schema-versioning.md#deferred). Tracked in [#165](https://github.com/bobbykim89/manguito-cms/issues/165).

### A Drizzle schema that doesn't compile is a silent migration no-op

If the `schema.ts` that drizzle-kit reads has a syntax error, `drizzle-kit
generate` prints "Transform failed", **exits 0** and writes nothing. `manguito
migrate` then prints "No new migration files generated", and `--dry-run` prints
"No new migration would be generated". The terminal check from PR #159 doesn't
catch it, because it watches only for drizzle-kit's no-TTY error.

The CLI writes this file itself (`generateSchemaFile` into `dist/generated/` or
`.manguito/`), so a user meets this only through a code-generation bug or a
hand edit of the generated file. Only `generate` was measured; `push` in
`manguito dev` is likely to behave the same.

A likely fix: watch for "Transform failed" in `runDrizzleKit`
([`packages/db/src/migrations/index.ts`](../../packages/db/src/migrations/index.ts))
the way it watches for the no-TTY error, and fail with the schema path.

Recorded in: [PR #159, "Findings left open"](https://github.com/bobbykim89/manguito-cms/pull/159). Tracked in [#161](https://github.com/bobbykim89/manguito-cms/issues/161).

## 2. Security

### Gated media serving

Media referenced only by unpublished content is still reachable by its direct
storage URL. Neither REST nor GraphQL surfaces unpublished content, but the
storage URL is public. This is the one open privacy gap.

Recorded in: [ADR api/0002](../adr/api/0002-public-admin-split.md),
[graphql-security.md, "Known limitation"](graphql-security.md),
[GraphQL user guide, "Limitations"](../graphql.md#limitations).
Tracked in [#166](https://github.com/bobbykim89/manguito-cms/issues/166).

## 3. Feature candidates

### Programmatic fields

From [programmatic-fields-design.md §8](programmatic-fields-design.md) and the
[user guide's "Limitations (v1)"](../programmatic-fields.md#limitations-v1):

- **A shared or size-bounded cache.** The cache is per-process, not shared
  across instances and not evicted by size. Lambda is the deployment target, so
  each instance warms its own cache. Strongest candidate in this group.
- **Request context in `ctx`** (the authenticated user, query parameters), for
  personalised values.
- **`ctx.resolve` for relations.** `ctx` sees only the record's own data.
- **Programmatic fields on paragraph types** (nested resolution).
- **Dotted `match.key` paths** into a nested key of the batch response.
- **Stored computed columns** (materialise on write).

### GraphQL

From the [GraphQL user guide, "Limitations"](../graphql.md#limitations):

- Mutations and subscriptions. Writes go through the admin REST API today.
- Cursor (Relay-style) pagination. Today's is offset pagination.
- A GraphQL endpoint for the admin API.
- Structured rich text. `text/rich` is a `String` today; a `JSON` scalar or a
  dedicated type was deferred in
  [graphql-implementation-design.md](graphql-implementation-design.md).

### Schema versioning

From [schema-versioning.md, "Deferred"](schema-versioning.md#deferred) and the
[user guide's "Known limitations"](../schema-versioning.md#known-limitations):

- Versioning paragraph types.
- A versioned OpenAPI document, so a generated client can target a pinned
  version ([ADR api/0012](../adr/api/0012-multi-version-public-api.md) currently
  lists only the working schema's paths).
- A support window, with a `Sunset` header.
- A union `/graphql` exposing every live version's fields.
- A smoke test that creates a version in `apps/sandbox` and exercises both
  route sets.

### OpenAPI

- A browsable docs page (Swagger UI, Scalar or similar). Phase 5 deferred it to
  v2, and [openapi-docs.md, "Non-goals"](openapi-docs.md) deferred it again.

### Storage

- Azure and GCP storage adapters, "Planned v2+" in
  [phase-01.md](../phase-01.md).

## 4. Housekeeping

- **Turborepo inputs for the cli `test` task** don't include `apps/sandbox`.
  `packages/cli/tests/sandbox-manguito-env.test.ts` reads the sandbox's schemas
  and its committed `src/manguito-env.d.ts`, so locally a sandbox-only edit can
  replay a cached pass. CI runs uncached, so it still catches a stale file. Fix:
  give the cli test task `"inputs": ["$TURBO_DEFAULT$",
  "$TURBO_ROOT$/apps/sandbox/schemas/**",
  "$TURBO_ROOT$/apps/sandbox/src/manguito-env.d.ts"]` (a `cli#test` entry, or a
  `packages/cli/turbo.json`). Keep `$TURBO_DEFAULT$`: `inputs` without it
  replaces the package's own files, and a cli source change would then replay a
  cached pass. Or move the check into the sandbox package. Left open on PR #156.
  Tracked in [#167](https://github.com/bobbykim89/manguito-cms/issues/167).
- **The repository throws on an invalid include**, where
  [ADR 0001](../adr/0001-throw-vs-result-boundary.md) asks for a Result on an
  expected condition. The routes now reject invalid includes first, so the
  column-as-identity design judged the throw unreachable from public routes and
  left it. Recorded in: [column-as-identity design, "Out of scope, recorded"](../superpowers/specs/2026-10-01-column-as-identity-design.md).
  Tracked in [#168](https://github.com/bobbykim89/manguito-cms/issues/168).

## Suggested order

1. One cleanup pull request, with one short spec, for the prefix normalization
   and the "cut" wording from §1, plus the Turborepo inputs from §4.
2. Then one feature, chosen by need. The two that fit the project's own
   priorities: the shared programmatic cache (Lambda) and gated media serving
   (privacy).

Everything else waits until someone asks for it, as the versioning design
already says of its own deferrals.
