# Programmatic fields

A **programmatic field** is a field whose value is *computed at read time* by a
TypeScript function you write, rather than stored in the database. It has no
column: it never appears in a form, is never submitted, and is never migrated.
When a content or taxonomy item is read through the public API, Manguito runs
your function and merges the result into the response.

Use them for values that are *derived* rather than *authored*:

- a constant that shouldn't live in the database,
- a value composed from other fields on the same record,
- a value fetched from an external API.

Programmatic fields are supported on **content types and taxonomy types**.

## The two-part authoring model

A programmatic field is declared in two places:

1. **The schema** declares that the field *exists* (so the API, registry, and
   admin know about it).
2. **A resolver file** supplies the *value* in TypeScript.

Both are required. At startup Manguito checks that every programmatic field has
exactly one resolver and that every resolver targets a real programmatic field —
a mismatch fails the server fast with a clear error, so a missing or mistyped
binding never ships silently.

### 1. Declare the field in the schema

Add a field with `"type": "programmatic"`. It only needs `name` and `label`:

```json
{ "name": "blog_summary", "label": "Summary", "type": "programmatic" }
```

Because a programmatic field has no input, `required` has no meaning and is
ignored if present. In a content type the field lives inside a `tab` like any
other; in a taxonomy type it sits in the flat `fields[]` array.

### 2. Write the resolver

Resolver files live in `src/programmatic/` by default (configurable — see
[Where resolvers live](#where-resolvers-live)). Each file **default-exports** a
single `programmaticField(...)` call that binds itself to a schema field and
supplies the function:

```ts
// src/programmatic/blog-summary.ts
import { programmaticField } from '@bobbykim/manguito-cms-core'

export default programmaticField(
  { schema: 'content--blog_post', field: 'blog_summary' },
  (ctx) => `${ctx.get('blog_title')} — ${ctx.get('blog_desc')}`,
)
```

`schema` is the machine name of the owning content/taxonomy type, and `field`
is the name of the `programmatic` field declared in that schema.

## The resolver function

The resolver receives a `ctx` and returns the field's value:

```ts
(ctx) => JsonValue | null | Promise<JsonValue | null>
```

A resolver runs once per item. To fetch for many items at once, use a
[batch resolver](#batch-resolvers) instead.

- The return value may be any JSON-serialisable value (string, number, boolean,
  object, array) or `null`. A resolver that returns `undefined` is treated as
  `null`.
- The function may be `async` — return a `Promise` when you need to `await`
  (e.g. an external `fetch`).

`ctx` exposes the **current record only**:

| Member | Description |
| --- | --- |
| `ctx.get(fieldName)` | The stored value of a sibling field on the same record. Synchronous — the record is already loaded, so there is no database round-trip behind it. `fieldName` is the field's **current** name, on every API version. A media field comes back as its resolved media object, and a reference comes back as its stored id, or as the resolved row when a REST request `?include=`s it. With the generated types file, `fieldName` is limited to the schema's fields and the result is typed. See [Typed `ctx`](#typed-ctx). |
| `ctx.record` | The whole record as a read-only object. |

`ctx` is deliberately limited to same-record data in v1: it still does not expose
the request or the authenticated user, but media fields are resolved. Keeping the
resolver a pure function of the record is what makes [caching](#caching) sound.

## Typed `ctx`

Manguito can type `ctx` from your schemas. Then `ctx.get('blog_title')` is a
`string`, and `ctx.get('blog_titel')` does not compile.

The types come from a file Manguito writes: `src/manguito-env.d.ts`. It adds
your schemas to an interface in core by module augmentation. Your resolver
files do not change. They still import `programmaticField` from
`@bobbykim/manguito-cms-core`.

```ts
// src/programmatic/blog-summary.ts
import { programmaticField } from '@bobbykim/manguito-cms-core'

export default programmaticField(
  { schema: 'content--blog_post', field: 'blog_summary', on_list: true },
  (ctx) => `${ctx.get('blog_title')} — ${ctx.get('blog_desc').slice(0, 60)}`,
)
```

What is typed:

- `schema` must be a content or taxonomy type in your project.
- `field` must be one of that type's programmatic fields.
- `ctx.get(name)`, `ctx.record`, the records `batch.fetch` receives, and the
  `ctx` that `batch.map` receives are typed from the schema's record.
- `batch.match.field` must be a name startup accepts (see
  [Matching rules](#matching-rules)).

Nothing is checked at runtime. The types describe what the API hands the
resolver.

### The generated file

Here is a small part of a real one:

```ts
// Generated by Manguito from your schemas. Commit this file, and do not edit
// or reformat it by hand: `manguito dev` and `manguito types` rewrite it.
import type { MediaValue } from '@bobbykim/manguito-cms-core'

declare module '@bobbykim/manguito-cms-core' {
  interface ManguitoSchemas {
    'content--blog_post': {
      record: {
        base_path_id: string
        blog_desc: string
        blog_hero_image: MediaValue | null
        blog_title: string
        published: boolean
        slug: string
        // ...
      }
      programmatic: 'blog_summary'
      matchable: 'blog_meta_desc' | 'blog_meta_title' | 'blog_title' | 'id' | 'slug'
    }
  }
}
```

Commit it. The types then work in CI with no generation step, and a pull
request shows the type change beside the schema change. Do not edit it by hand.

The file is plain TypeScript with 2-space indents, single quotes and no
semicolons. If your formatter rewrites it anyway, add
`src/manguito-env.d.ts` to the formatter's ignore file (for example
`.prettierignore`). `manguito validate` compares the file byte for byte, apart from
line endings, so a reformatted file is reported as out of date.

Without the file, nothing breaks. `schema` and `field` accept any string, and
`ctx.get` returns `unknown`.

### Keeping it current

| Command | What it does with the file |
| --- | --- |
| `manguito dev` | Writes it at startup and whenever a schema reload passes its checks. It writes only when the content changed. |
| `manguito types` | Writes it. Use it on a fresh clone, in a project that does not run `dev`, or after editing a schema without `dev` running. |
| `manguito validate` | Fails if the file exists but differs from what the schemas generate. Warns, and does not fail, if the file is missing. |
| `manguito build` | Does nothing with it. Types do not affect the build. |

`manguito types` loads `manguito.config.ts`, like `validate` does, so
`DB_URL` must be set. It makes no database connection. Locally, run
`manguito types --env .env`. In CI, set `DB_URL` in the job's environment
(any valid connection string works) before running `manguito validate` or
`manguito types`.

`manguito types` and `manguito validate` also warn when `tsconfig.json` does
not load the file. They resolve `tsconfig.json` as TypeScript does, so any
`include` glob that matches the file counts (`src/**/*.ts`, `.`), and
`exclude`, `files` and `extends` apply. A solution-style `tsconfig.json`
(`"files": []` with `references`) counts when a project it references loads
the file. `validate` checks only once the file exists. To fix the warning, add
`src` to `include`, and make sure `exclude` doesn't remove the file:

```json
{ "include": ["manguito.config.ts", "src"] }
```

New projects from `create-manguito` already include `src`.

### Schema first

Declare the programmatic field in the schema first, as startup already
requires. With `manguito dev` running, saving the schema updates the file, so
the field is typed when you write the resolver. Without `dev`, run
`manguito types` after editing the schema. Until then, `field` fails to
type-check, and `validate` reports the file as out of date.

The first run after upgrading can surface real type errors in existing
resolvers, such as a field that can be `null`.

### Value types

| Field type | Type in `ctx` |
| --- | --- |
| `text/plain`, `text/rich`, `date` | `string` |
| `integer` | `number` |
| `float` | `string` (a decimal reads back as text, `"4.5000"`) |
| `boolean` | `boolean` |
| `enum` | a union of its allowed values (`string` if none) |
| `image`, `video`, `file` | `MediaValue` (the media object public reads embed, without `reference_count`) |
| `reference`, `paragraph` | `unknown` (REST and GraphQL hand over different things) |
| system fields | `id`, `slug`, `base_path_id` and the other system text fields are `string`, `published` is `boolean`, `created_at` and `updated_at` are `string` |

A type gets `| null` when the database column allows null. That follows the
column, not the schema's `nullable`: an optional boolean is `NOT NULL`, so it
is plain `boolean`.

Dates and timestamps reach a resolver as Postgres text, for example
`2026-12-14 18:26:02.434881`. They are not ISO strings. Parse them yourself if
you need a `Date`.

## Options

Pass options in the first argument alongside `schema` and `field`:

| Option | Type | Default | Purpose |
| --- | --- | --- | --- |
| `cache` | `{ ttl: number }` | *(none)* | Memoise the result per item for `ttl` **seconds**. Omit for a fresh computation on every read. See [Caching](#caching). |
| `on_list` | `boolean` | `false` | Whether the field resolves on collection (list) endpoints. See [Read behaviour](#read-behaviour). |
| `fallback` | `JsonValue \| null` | `null` | Value used when the resolver throws or times out. See [Failure handling](#failure-handling). |
| `timeout` | `number` | `5000` | Per-resolver timeout in **milliseconds**. Exceeding it is treated as a failure. |
| `returns` | zod schema | *(none)* | The shape of the value. Types the GraphQL and OpenAPI output and checks every value at runtime. See [Declaring the value's type](#declaring-the-values-type). |
| `batch` | `{ fetch, match, map? }` | *(none)* | Resolve many items with one upstream call. See [Batch resolvers](#batch-resolvers). |

The signature is `programmaticField(options, resolve?)`. You need either a
per-item resolver (`resolve`) or `batch`. You can give both. If you do, they
must return the same value for an item: they share one per-item cache, so with
`cache` set either one's result can be served for the other.

```ts
export default programmaticField(
  {
    schema: 'content--blog_post',
    field: 'blog_summary',
    cache: { ttl: 300 },
    on_list: true,
    fallback: null,
    timeout: 5000,
  },
  async (ctx) => { /* ... */ },
)
```

## Declaring the value's type

Pass `returns` a zod schema to describe the value. Import `z` from core:

```ts
import { programmaticField, z } from '@bobbykim/manguito-cms-core'

export default programmaticField(
  {
    schema: 'content--blog_post',
    field: 'external_post',
    returns: z.object({
      content: z.string(),
      author: z.object({ name: z.string() }),
    }),
    fallback: null,
  },
  async (ctx) => { /* ... */ },
)
```

With `returns` set:

- Every value is checked with `returns.safeParseAsync`, so async refinements
  work. The check is bounded by the field's `timeout`. The parsed output is what the API returns, so zod strips unknown keys.
  A value that fails the check, or whose check throws, gets `fallback` and is
  never cached. The log line names the first failing path and zod's message.
- A resolver or `map` that returns `null` is served as `null`. It is not
  checked against `returns`, does not get `fallback`, and is cached like any
  other value when `cache` is set.
- `fallback` must satisfy `returns`, or be `null`. This is checked at startup,
  except when `returns` has an async refinement, which can't be checked then.
- The public OpenAPI document describes the field with `returns` (nullable).
- GraphQL builds a real type for the field instead of `JSON`.

Without `returns` the field is untyped: `JSON` in GraphQL, free-form in OpenAPI.

### GraphQL type mapping

| zod | GraphQL |
| --- | --- |
| `z.string()` | `String` |
| `z.iso.datetime()`, `z.date()` | `DateTime` |
| `z.int32()` | `Int` |
| any other number | `Float` |
| `z.boolean()` | `Boolean` |
| `z.enum([...])` | GraphQL enum (`String` if a value isn't a valid identifier, or is `true`, `false` or `null`) |
| `z.object({...})` | object type |
| `z.array(...)` | list |
| `.optional()`, `.nullable()`, `.default()` | nullable |
| `.describe('...')` | the type or field description |

The type is named `<Type><Field>`, for example `BlogPostExternalPost`. A nested
object adds its key: `BlogPostExternalPostAuthor`. Keys are camelCased. The
field itself is always nullable, because it can fall back to `null`.

Unsupported zod types (union, record, tuple and so on) make the GraphQL
schema fail to build: the endpoint returns 500, and the startup log names the
field. REST keeps working.

A generated type name must be new. If it matches another type, a built-in one
such as `PageMeta`, `Media`, `DateTime` or `<Type>List`, or another name
generated from the same `returns` (`authorName` and `author.name` both give
`…AuthorName`), the GraphQL schema fails the same way with a
`GraphQL type name collision` error. Rename the field or the key.

## Batch resolvers

A per-item resolver that calls an upstream makes one call per item. A batch
resolver makes one call for many items. It receives the records, calls the
upstream once, and Manguito matches the answers back to the records.

```ts
batch: {
  fetch(records),              // one upstream call for these records
  match: { field, key },       // how to pair records with upstream entries
  map?(upstream, ctx),         // optional: reshape one upstream entry
}
```

- `fetch(records)` receives the records that need a value and returns an array.
- `match.field` is the record's field. `match.key` is the key on each upstream
  entry. `key` is top-level only.
- `map(upstream, ctx)` turns the matched upstream entry into the field's value.
  Without it, the entry itself is the value. Each `map` call is bounded by
  `timeout`, like `fetch`.

### Which resolver runs where

| Read | Resolver used |
| --- | --- |
| Single item | The per-item resolver if present, else `batch.fetch([record])`. |
| List (`on_list: true`) | One `batch.fetch` if `batch` is set. Otherwise the per-item resolver, at most 10 in flight per list (REST) / per field (GraphQL). |

In REST that is one `batch.fetch` per field per list response. In GraphQL it is
one per field per nesting level of a query. In GraphQL, "single item" means the
row a single-item root query returns (`post(slug:)`, a singleton, a taxonomy by
id). Two aliased single-item queries in one request still use the per-item
resolver, and so does a single-item query beside a list query that selects the
same field. Rows reached through a relation count as list context, even under a
single item.

### Matching rules

- Keys compare as strings: `String(a) === String(b)`.
- If several upstream entries share a key, the first wins. Entries that aren't
  objects are skipped.
- A record whose match value is `null`/`undefined`, or that has no match,
  gets `fallback`.
- `match.field` can be `id`, `slug` (content types only), or a field of type
  `text/plain`, `integer` or `enum` that hasn't been removed. Anything else
  fails at startup. `float` is excluded: a decimal reads back as Postgres
  prints it (`"4.5000"`), so it would never equal an upstream `4.5`.
- `batch` without a `fetch` function fails at startup.

### Worked example

The test endpoint `https://manguito-page.bobbykim.dev/api/post` returns
`{ ok, data: { posts: [...] } }`. Each post has `_id`, `content` and a nested
`author: { _id, name }`. It ignores id filters, so it always returns everything.

```ts
// src/programmatic/external-post.ts
import { programmaticField, z } from '@bobbykim/manguito-cms-core'

export default programmaticField({
  schema: 'content--blog_post',
  field: 'external_post',
  on_list: true,
  cache: { ttl: 300 },
  fallback: null,
  returns: z.object({
    content: z.string(),
    author: z.object({ name: z.string() }),
  }),
  batch: {
    async fetch() {
      const res = await fetch('https://manguito-page.bobbykim.dev/api/post')
      const body = await res.json()
      return body.data.posts
    },
    match: { field: 'external_post_id', key: '_id' },
  },
})
```

`external_post_id` is a `text/plain` field on the blog post. A list of 20 posts
makes one `fetch` call, and `returns` strips the other keys.

### Memoising the upstream response

Cached items are left out of `fetch`'s records, and `fetch` isn't called when
every item is cached. An upstream that always returns everything is still
fetched once per page that has cache misses. To call it once per TTL, memoise
inside `fetch`:

```ts
let cached: { value: unknown[]; expires: number } | null = null

async function fetchAll(): Promise<unknown[]> {
  if (cached && cached.expires > Date.now()) return cached.value
  const res = await fetch('https://manguito-page.bobbykim.dev/api/post')
  const body = await res.json()
  cached = { value: body.data.posts, expires: Date.now() + 60_000 }
  return cached.value
}
```

Then use `batch: { fetch: fetchAll, match: { ... } }`.

## Read behaviour

Programmatic fields resolve when an item is read through the **public API**, and
the result is merged into the item under the field's name.

- **Single-item reads** (e.g. `GET /api/posts/:slug`, singletons, taxonomy
  `GET /api/taxonomy/<type>/:id`) resolve **all** of the item's programmatic
  fields.
- **List reads** (e.g. `GET /api/posts`) resolve **only** fields with
  `on_list: true`. Others are omitted from the list items.
- **GraphQL** follows the same rule. A list query that selects a field without
  `on_list: true` gets `null` for it, plus one entry in `extensions.warnings`
  (no `errors`):

  ```json
  {
    "code": "PROGRAMMATIC_NOT_ON_LIST",
    "message": "BlogPost.externalPost is not resolved in lists. Set on_list: true in its programmaticField to enable it.",
    "field": "BlogPost.externalPost"
  }
  ```

  That is one entry per field per response.

This split exists for performance. A list can return up to 100 items per page,
so a field that does I/O (an external API call) resolving once per item means up
to 100 outbound calls for a single request. Keeping `on_list` off by default
means that amplification can't happen by accident; opt in only for fields that
are cheap or well-cached. When a field *does* opt into lists, resolution runs
with a bounded concurrency cap so a page can't fan out without limit.

Programmatic fields are not part of the database, so they **cannot be used as
filters** (`filter[...]`) or sort fields.

## Caching

By default a resolver runs on every read. Add `cache: { ttl }` to memoise its
result **per item** for `ttl` seconds:

```ts
{ schema: 'content--order', field: 'live_status', cache: { ttl: 60 } }
```

Caching is opt-in per field because the three use cases differ:

- A **constant** or a value **derived from sibling fields** does no I/O —
  recomputing it every read is effectively free, and caching would only risk
  serving a stale value after an edit. Leave these uncached.
- A value fetched from an **external API** is the case that benefits: `ttl`
  bounds how often the upstream is called.

The cache is an in-process cache keyed by item. Note that on serverless
platforms (e.g. Lambda) each warm instance has its own cache, so a cached value
is shared only within an instance's lifetime. Failed/timed-out results are
**never** cached — a transient upstream error is retried on the next read rather
than pinned as the fallback for the whole `ttl` window.

The cache holds at most `programmatic.cache.max_entries` entries across all
fields (default 10,000). When it is full, the least recently used entry is
dropped, so items that are still being read stay cached. Set it to `0` to turn
caching off for every field. A field with `ttl: 0` is never cached and takes
no room in the cache. See
[configuration.md](./configuration.md#programmatic).

## Failure handling

Resolvers are isolated. If a resolver throws, rejects, or exceeds its `timeout`,
the field takes its `fallback` (default `null`) and the rest of the item is
returned normally with `200 OK` — one flaky resolver never fails the whole
response. Failures are logged server-side.

Batch resolvers fail per batch:

- A `fetch` that throws, rejects, times out (`timeout`) or returns a non-array
  gives every record in that batch `fallback`, with one log line.
- A `map` that throws or exceeds `timeout` affects only its own record.
- With `returns` set, a value that fails `returns`, or whose check throws, gets
  `fallback`. A `null` value is served as `null` without being checked. Failed
  values are never cached.

```ts
export default programmaticField(
  { schema: 'content--product', field: 'price', fallback: null, timeout: 3000 },
  async (ctx) => {
    const res = await fetch(`https://pricing.example.com?id=${ctx.get('sku')}`)
    const data = await res.json()
    return data.price            // number, or `fallback` if the call fails/times out
  },
)
```

## In the admin panel

A programmatic field is shown in the edit form as a **read-only row** — its label
plus a "Computed at read time" note. It has no input and never contributes to the
save payload, so editors can see the field exists and understand that its value
comes from the resolver, not from them.

## Where resolvers live

Resolver files are discovered under `src/programmatic/` by default. Any `.ts`
file in that directory (recursively) that default-exports a `programmaticField`
is loaded. If the directory doesn't exist, no resolvers are loaded.

To use a different directory, set `programmatic.dir` in `manguito.config.ts`:

```ts
export default defineConfig({
  // ...
  programmatic: { dir: './src/resolvers' },
})
```

In `manguito dev`, edits to a resolver file are picked up automatically. In
`manguito build`, the resolver files are compiled into the server bundle.

## Worked examples

### Constant

```json
{ "name": "api_version", "label": "API Version", "type": "programmatic" }
```

```ts
// src/programmatic/api-version.ts
import { programmaticField } from '@bobbykim/manguito-cms-core'

export default programmaticField(
  { schema: 'content--settings', field: 'api_version', on_list: true },
  () => 'v1',
)
```

### Derived from sibling fields

```json
{ "name": "blog_summary", "label": "Summary", "type": "programmatic" }
```

```ts
// src/programmatic/blog-summary.ts
import { programmaticField } from '@bobbykim/manguito-cms-core'

export default programmaticField(
  { schema: 'content--blog_post', field: 'blog_summary', on_list: true },
  (ctx) => `${ctx.get('blog_title')} — ${String(ctx.get('blog_desc') ?? '').slice(0, 60)}`,
)
```

Response:

```json
{
  "ok": true,
  "data": {
    "blog_title": "Hello world",
    "blog_desc": "A first post",
    "blog_summary": "Hello world — A first post"
  }
}
```

### Fetched from an external API

```json
{ "name": "transaction", "label": "Transaction", "type": "programmatic" }
```

```ts
// src/programmatic/transaction.ts
import { programmaticField } from '@bobbykim/manguito-cms-core'

export default programmaticField(
  { schema: 'content--order', field: 'transaction', cache: { ttl: 300 }, fallback: null },
  async (ctx) => {
    const res = await fetch(`https://api.example.com/tx?id=${ctx.get('transaction_id')}`)
    return res.json()
  },
)
```

Here `cache.ttl` keeps the upstream from being hit on every read, and `fallback`
keeps a failed lookup from breaking the response. `on_list` is left off, so the
external call only happens on single-item reads.

## Limitations (v1)

- Supported on content and taxonomy types only — not on paragraph types.
- `match.key` is top-level only. There is no dotted path into a nested key.
- `ctx` exposes same-record data only — no request context (user, query params)
  and no resolved relations.
- The cache is per-process and not shared across instances.

## See also

- [`README.md`](../README.md) — project overview and quick start.
- [`schema-authoring.md`](./schema-authoring.md) — declaring fields and the full
  list of field types.
- [`configuration.md`](./configuration.md) — the `manguito.config.ts` reference.
