# Programmatic fields: declared types and batch resolvers — design

**Date:** 2026-12-13
**Status:** draft, awaiting approval
**Touches:** `@bobbykim/manguito-cms-core`, `@bobbykim/manguito-cms-api`, `@bobbykim/manguito-cms-cli`
**Background:** [programmatic-fields.md](../../programmatic-fields.md), [v2/programmatic-fields-design.md](../../v2/programmatic-fields-design.md), [v2/graphql-schema-mapping.md](../../v2/graphql-schema-mapping.md) §6

## Intent

Programmatic fields are often used to fetch data from an external API. Two
problems make them awkward for that today:

1. **No structured type.** Every programmatic field is typed as the opaque
   `JSON` scalar in GraphQL (`scalarOutputType` in
   `packages/api/src/graphql/type-mapping.ts`) and as `z.unknown()` in the
   public OpenAPI document (`fieldSchema` in
   `packages/api/src/openapi/field-schemas.ts`). A resolver that returns an
   object works, but a GraphQL client cannot select fields inside it
   (`transaction { amount }` is rejected, since `JSON` is a leaf), and codegen
   sees `any`. The original GraphQL mapping design promised an output type
   "derived from the programmatic field's declared return type"; it was never
   built.
2. **One upstream call per item in lists.** A GraphQL list query that selects a
   programmatic field runs the resolver once per item, with no concurrency cap
   (`programmaticFieldResolver` → `ctx.resolver.resolveItem` per parent row).
   GraphQL ignores `on_list` entirely. When the upstream API can return many
   records in one call, a page of 100 items still makes 100 calls. REST lists
   avoid this only by omitting the field unless `on_list: true`, and then run
   per-item at a cap of 10 (`LIST_CONCURRENCY` in
   `packages/api/src/programmatic/resolve.ts`).

The maintainer wants: (1) a field's value to be queryable as a real GraphQL type;
(2) an optional batch mode where one upstream call serves every item in a list,
matched back to items by a key the author picks; (3) list exposure to remain an
explicit, informed opt-in (`on_list`) on **both** REST and GraphQL.

## Goals

- A programmatic field may declare its return type. GraphQL exposes it as a
  real object/list type; the public OpenAPI document uses the same shape.
- A programmatic field may declare a batch resolver: one call for many records,
  results matched to records by a declared key pair.
- `on_list` governs list exposure on GraphQL as it already does on REST.
- GraphQL resolves only the programmatic fields a query selects (today
  selecting one runs every programmatic field on the type).
- Existing resolvers keep working without edits, apart from the GraphQL
  list-behaviour change in [Breaking change](#breaking-change).

## Non-goals

- Request context in `ctx` (user, query params). Still same-record only.
- Programmatic fields on paragraph types.
- Arguments on programmatic GraphQL fields.
- A shared/distributed cache. The cache stays per-process.
- Filtering or sorting by programmatic fields.

## Anti-goals

- A batch field that silently falls back to per-item calls in a list. If an
  author declared batch, a list read must never fan out per item.
- A declared type that the GraphQL schema trusts but nothing checks: a value
  that doesn't match must not surface as a GraphQL execution error halfway
  through a response.
- Any change that makes an existing programmatic field fail at startup.

## Approaches considered

### Where the type is declared

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | zod schema in the resolver file: `returns: z.object({...})` | TypeScript checks the resolver's return against it; the same schema validates at runtime; OpenAPI already speaks zod; GraphQL needs a converter for a supported subset. Core already depends on zod (ADR core/0006), so no new dependency. |
| B | `returns` shape in the schema JSON | Declarative and visible in the registry, but the type lives in a different file from the code that must satisfy it, and nothing type-checks the resolver against it. |
| C | GraphQL SDL string in the resolver file | Familiar to GraphQL users, but GraphQL-only: REST typing and runtime validation each need an SDL parser. |

### How batch results are matched to items

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Author declares `match: { field, key }`; Manguito matches | What the maintainer described. No matching code per author. Optional `map` reshapes a matched record. |
| B | Batch function returns a map item-id → value | Most flexible, but every author re-writes the matching. |

The maintainer picked A for both.

## Design

### Authoring API (core)

`programmaticField` gains two options and an optional second argument:

```ts
import { programmaticField, z } from '@bobbykim/manguito-cms-core'

export default programmaticField(
  {
    schema: 'content--blog_post',
    field: 'external_post',
    on_list: true,
    cache: { ttl: 300 },
    returns: z.object({
      _id: z.string(),
      content: z.string(),
      author: z.object({ _id: z.string(), name: z.string() }),
    }),
    batch: {
      fetch: async (records) => {
        const res = await fetch('https://manguito-page.bobbykim.dev/api/post')
        const body = await res.json()
        return body.data.posts          // upstream records, any order
      },
      match: { field: 'external_post_id', key: '_id' },
      // map: (upstream, ctx) => ({ ... }) — optional reshape
    },
  },
  // per-item resolver — optional when `batch` is given
  async (ctx) => {
    const res = await fetch(`https://example.com/post/${ctx.get('external_post_id')}`)
    return res.json()
  },
)
```

- **`returns`** (optional): a zod schema. When present, the resolver's and
  `map`'s return types are inferred from it (`z.infer`), so TypeScript rejects a
  mismatched return. Absent → `JSON`, exactly as today.
- **`batch`** (optional):
  - `fetch(records)` receives the records (each a read-only record, as
    `ctx.record` is today) and returns an array of upstream records, in any
    order and of any length.
  - `match.field`: a field name on the CMS record, read the same way `ctx.get`
    reads it (current field names, on every API version).
  - `match.key`: a top-level key on each upstream record.
  - `map(upstream, ctx)` (optional): turns a matched upstream record into the
    field's value. Absent → the upstream record itself is the value.
- **Per-item resolver**: now optional, but at least one of it or `batch` is
  required.
- **`z` re-export** (my call): core re-exports `z` from its own zod dependency,
  so the schema an author builds is from the same zod major version the API
  inspects. Authors may still import `zod` directly if it is v4.

`ProgrammaticFieldDefinition` carries `returns`, `batch`, and `resolve` (now
optional). The object stays a plain object with the `__manguito_programmatic`
marker.

### Which resolver runs where

| Read | Per-item only | Batch only | Both |
|---|---|---|---|
| Single item (REST or GraphQL) | per-item | `batch.fetch([record])` | per-item |
| List, `on_list: true` | per-item, cap 10 | one `batch.fetch` | one `batch.fetch` |
| List, `on_list` off | REST: omitted. GraphQL: `null` + warning | same | same |

"One `batch.fetch`" means one call per (request, field) for all rows that need
the field in that request, minus cache hits (below). Batch never degrades to
per-item calls in a list (anti-goal).

### Matching rules (my calls)

- Keys compare as strings: `String(record[match.field]) === String(upstream[match.key])`,
  so a numeric id and a string id match.
- A record whose `match.field` is `null`/`undefined` gets `fallback` (default
  `null`) and is still passed to `fetch`, so the author can see it but is not
  required to handle it.
- A record with no matching upstream record gets `fallback`.
- Duplicate upstream keys: the first one wins.
- `match.key` is top-level only in this version (no dot paths).
- **Allowed `match.field`:** the system columns `id` and `slug` (slug on
  content types only), and schema fields of type `text/plain`, `integer`,
  `float` or enum. Media, reference, paragraph, rich text, boolean, date and
  programmatic fields fail at startup. A media field reaches `ctx.get` as an
  object, and a reference can arrive as an id or as a resolved row. Either
  would stringify to `[object Object]`, so every record would silently get
  `fallback`, and REST and GraphQL could disagree.

### Failure, timeout, validation

- `batch.fetch` throws, rejects, or exceeds `timeout` → every record in that
  batch gets `fallback`; one log line names the field and the batch size. The
  rest of the response is unaffected (same isolation as today's `runOne`).
- `map` throws for one record → that record gets `fallback`; others are kept.
- **Validation:** when `returns` is set, every resolved value (per-item, or
  per matched record after `map`) is checked with `returns.safeParse`. A
  failure is treated like a thrown resolver: `fallback`, logged, never cached.
  The parsed output (`data`) is what's returned, so zod's stripping of unknown
  keys applies.
- `fallback` itself must satisfy `returns` (or be `null`). Checked at startup.
- Declared fields are nullable in GraphQL regardless of zod optionality,
  because `fallback` defaults to `null`. Required-ness inside the object follows
  zod (`.optional()` / `.nullable()` → nullable; otherwise non-null).

### Caching with batch

The existing cache is per item (`schema::field::itemId`, in
`createProgrammaticResolver`). Batch keeps that key:

- Before calling `fetch`, cached items are served from the cache and left out
  of `records`. If every record is a hit, `fetch` is not called.
- After a successful batch, each matched and validated value is cached per
  item. A `fallback` from a failure, a missing match, or a failed validation is
  never cached, as today.

This is a correction to what I said in the conversation. I suggested caching
"the one batch response". The per-item cache can't do that, because the
response depends on which records were asked for. An upstream that always
returns everything (like the test endpoint) is fetched once per page that has
misses. An author who wants one upstream call per TTL across pages can memoise
inside `fetch`. The docs will show how.

### GraphQL

**Types.** `scalarOutputType` returns `JSONScalar` for programmatic fields;
`buildGraphQLSchema` will instead build a GraphQL type from `returns` when the
field's definition has one. Conversion (zod 4 → GraphQL):

| zod | GraphQL |
|---|---|
| `z.string()` | `String` |
| `z.int32()` | `Int` |
| `z.number()`, `z.int()`, `z.number().int()` | `Float` |
| `z.boolean()` | `Boolean` |
| `z.iso.datetime()` / `z.date()` | `DateTime` |
| `z.enum([...])` | GraphQL enum (same identifier rule and `String` fallback as field enums) |
| `z.object({...})` | object type |
| `z.array(T)` | `[T]` |
| `.optional()` / `.nullable()` / `.nullish()` | nullable |
| `.default()`, `.describe()` | unwrapped; `describe` → GraphQL description |

Only `z.int32()` maps to GraphQL `Int` (my call). GraphQL `Int` is 32-bit, but
zod's `.int()` accepts any safe integer, so an upstream value above 2^31 would
pass `safeParse` and then fail GraphQL serialisation mid-response (anti-goal).
`z.int32()` rejects such values in validation, so they become `fallback`
instead.

Anything else (unions, records, tuples, intersections, transforms, lazy,
`any`/`unknown` inside an object) fails GraphQL schema building with an error
naming the field and the unsupported zod type, with a fix: use one of the
supported types, or drop `returns` to keep `JSON`. A test must show that
applying that fix clears the error (AGENTS.md rule).

**Where GraphQL-only errors surface** (my call, following the existing
pattern). The unsupported-type and type-name-collision checks run inside
`buildGraphQLSchema`. `createCmsApp` loads GraphQL through a dynamic import and
catches schema-building errors per endpoint (ADR api/0006). That endpoint then
answers 500 and logs the error, while REST keeps running. A REST-only app
(GraphQL off) can therefore use any zod type in `returns`. REST validation and
OpenAPI are zod-native. Checks that aren't specific to GraphQL (the list under
[Startup validation](#startup-validation)) still fail the whole app at startup.

**Type names.** The type is named `<GraphQL type name><GraphQL field name>`, in
PascalCase (e.g. `BlogPost` + `externalPost` → `BlogPostExternalPost`). A nested
object adds its key the same way (`BlogPostExternalPostAuthor`). Object keys
inside `returns` are camelCased by the same rule as field labels in
`packages/api/src/graphql/naming.ts`. A collision with an existing type name is
a startup error. Programmatic fields are never versioned, so every versioned
schema (`/graphql/vN`) gets the same type.

**Resolution.** Two changes replace today's `programmaticMemo` →
`resolveItem` path:

1. **Per-field, not per-row.** Each programmatic field resolves only itself.
   Building the record a resolver reads (the media enrichment and current-label
   projection in `resolveProgrammaticRow`) stays memoised per parent row, so
   two selected fields still build the record once.
2. **A DataLoader per (type, field) per request**, next to
   `createRelationLoaders`. Its batch function either calls `batch.fetch` once,
   or (per-item only) runs the per-item resolver under the existing pool at
   `LIST_CONCURRENCY`.

**Guarantee: one `batch.fetch` per (request, field, nesting level)** (my call).
A DataLoader batches the loads made in one tick. In
`blogPosts { externalPost related { externalPost } }` the nested rows only
exist after the relation loader resolves, so that query makes two calls, one
per level. That is still bounded by query depth, never by item count, which is
what the anti-goal requires. Collecting across the whole execution would mean
a custom executor for little gain. The earlier "one call per (request, field)"
wording in [Which resolver runs where](#which-resolver-runs-where) means one
per level in GraphQL. REST has no nesting, so it is exactly one there.

**`on_list` and the warning.** A programmatic field without `on_list: true`
resolves only on the root row of a single-item query (`singleBySlugResolver`,
`singletonResolver`, `taxonomySingleResolver`). Anywhere else (items of a
collection query, and any row reached through a relation, including from a
single item) it resolves to `null` and adds a warning. My call on "anywhere
else": a single reference inside a 100-item list costs 100 calls just like a
list does.

The warning goes in the response's `extensions.warnings`, not `errors`, so that
clients which treat any error as a failure keep working:

```json
{
  "data": { "blogPosts": { "data": [{ "externalPost": null }] } },
  "extensions": {
    "warnings": [{
      "code": "PROGRAMMATIC_NOT_ON_LIST",
      "message": "blogPost.externalPost is not resolved in lists. Set on_list: true in its programmaticField to enable it.",
      "field": "BlogPost.externalPost"
    }]
  }
}
```

There is one warning per (type, field) per response, not one per row. The
handler is Yoga (`createGraphQLHandler`), so the warnings are collected on the
request context and added by a Yoga plugin when the result is produced.
Because the message suggests a fix, a test must show that setting `on_list:
true` clears it.

### REST

- `resolveList` (only for `on_list` fields, unchanged) uses `batch.fetch` once
  per field when the field has `batch`; otherwise it uses the per-item pool as
  today.
- `resolveItem` uses the per-item resolver, or `batch.fetch([record])` when the
  field is batch-only.
- `returns` validation applies to REST too, so both APIs return the same value.
- OpenAPI: `fieldSchema`'s `programmatic` case returns the definition's
  `returns` (made nullable) instead of `z.unknown()` on the public surface. The
  schema registered for OpenAPI needs the resolver map, which `createCmsApp`
  already holds (`resolverMap`). How it gets to the OpenAPI builder is left to
  the builder.

### Startup validation

`validateResolverBindings` (or a sibling check at the same point in
`createCmsApp`) also rejects:

- a definition with neither a per-item resolver nor `batch`;
- `batch` without `match.field` / `match.key`, or with a `match.field` that is
  not an allowed match field (below);
- `returns` using an unsupported zod type (GraphQL conversion, above);
- a `fallback` that fails `returns`.

Each message names `schema::field` and the fix. Each needs a test that applies
the fix and shows the error clears.

### CLI

`isProgrammaticFieldDefinition` in `packages/cli/src/utils/programmatic-loader.ts`
requires `typeof resolve === 'function'`, so it would reject a batch-only
definition. It must accept `resolve` or `batch.fetch` being a function. Its
error message ("Each resolver file must `export default programmaticField(...)`")
stays accurate.

### Breaking change

GraphQL list queries that select a programmatic field without `on_list: true`
return `null` + a warning, where today they return the value. This is
deliberate (the maintainer's call). The changeset for
`@bobbykim/manguito-cms-api` must say so and point to `on_list`. REST behaviour
is unchanged for fields without `batch` and `returns`.

### Docs

- `docs/programmatic-fields.md`: `returns`, `batch` (with the test endpoint as
  the worked example), the resolver table above, the memoise-inside-`fetch`
  pattern, GraphQL `on_list` behaviour, and validation.
- `docs/graphql.md`: programmatic fields are typed from `returns` or else
  `JSON`; list behaviour and `extensions.warnings`.
- `docs/v2/graphql-schema-mapping.md` §6: now true; link to this spec.

### Changesets

`core` (new options, `z` re-export), `api` (behaviour change, types, batch),
`cli` (loader accepts batch-only definitions).

## Testing notes for the plan

- Use the sandbox (`apps/sandbox`) for a manual end-to-end check against
  `https://manguito-page.bobbykim.dev/api/post`: this endpoint ignores id
  filters and returns every post with `_id`, `content`, and a nested `author`.
  Automated tests must not hit the network. Stub `fetch` or pass a local
  function.
- The tests that matter most for regressions (each must name the mutation it
  rejects, per PLAN-QUALITY.md):
  - a GraphQL list of N items selecting a batch field calls `fetch` **once**
    (rejects: per-item fallback);
  - selecting one programmatic field in GraphQL does not run another on the
    same type (rejects: keeping `resolveItem`);
  - a nested selection `externalPost { author { name } }` returns the nested
    value (rejects: `JSON` type);
  - a value failing `returns` yields `fallback` and is not cached (rejects:
    unchecked pass-through, or caching the fallback);
  - GraphQL list without `on_list` gives `null` plus exactly one warning per
    field (rejects: resolving anyway, or one warning per row);
  - a cached item is not passed to `fetch` (rejects: refetching hits).

## Left to the builder

- How `ProgrammaticFieldDefinition` is typed generically over `returns`
  (overloads vs a generic parameter), as long as `z.infer` drives the resolver
  return type and existing call sites compile unchanged.
- How the resolver map reaches `buildGraphQLSchema` and the OpenAPI builder.
- Where list-vs-single context is tracked in GraphQL (e.g. a per-request
  `WeakSet` of root single-item rows).
- The Yoga plugin hook used to attach `extensions.warnings`.
- The exact log line wording.
- What happens when camelCasing the keys in `returns` makes them collide or
  produces an invalid GraphQL name (e.g. `_id` next to `id`). It must be a
  GraphQL schema-building error, not a silent overwrite.
- Names for nested enum and array element types, how `z.date()` appears in
  OpenAPI, and de-duplicating records within one batch.
