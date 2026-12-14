# Typed `ctx` for programmatic resolvers — design

**Status:** Approved and implemented (branch feat/programmatic-typed-ctx).

## Intent

A programmatic resolver reads its sibling fields with `ctx.get('blog_title')`,
which is typed `unknown` today. Authors either cast (`as string`), which hides
real cases (a field that is null, a field whose type changed, a typo), or narrow
by hand every time. The maintainer asked whether a `ctx.get<string>()` generic
would help. It would not: a generic that only shapes the return type is a cast
under another name.

The goal is real types: Manguito already parses every schema, so it can tell
TypeScript what each schema's record holds. Then `ctx.get('blog_title')` is
`string | null` without the author writing anything, and `ctx.get('blog_titel')`
does not compile.

## Goals

- `ctx.get(name)` is typed from the schema named in `programmaticField`'s
  `schema` option: the argument is limited to that record's field names, and the
  result is the field's value type.
- `ctx.record`, the records `batch.fetch` receives, and the `ctx` `batch.map`
  receives are typed the same way.
- `schema` must be a known content or taxonomy type, `field` one of that type's
  programmatic fields, and `batch.match.field` one of the names the startup check
  allows (see "Matchable names" below).
- Types follow schema edits: saving a schema file while `manguito dev` runs
  updates them.
- Resolver files do not change: they keep `import { programmaticField } from
  '@bobbykim/manguito-cms-core'`.

## Non-goals

- Runtime checking of `ctx.get` values. The types describe what the API layer
  hands the resolver; nothing new runs at request time.
- Typing anything other than programmatic resolvers (REST clients, GraphQL
  clients, the admin panel).
- A typed `ctx.get` for paragraph types: programmatic fields are not supported
  there (docs/programmatic-fields.md).

## Anti-goals

- **A type that lies.** A field typed `string` that can be `null`, or a float
  typed `number` when the resolver receives `"4.5000"`, is worse than `unknown`.
  Where REST and GraphQL hand the resolver different things, the type is their
  union, or `unknown`.
- **Breaking a project that has no generated file.** Without it, every option
  and `ctx` behave exactly as today: `schema` and `field` accept any string and
  `ctx.get` returns `unknown`.
- **Breaking existing resolvers on upgrade.** The first `manguito dev` or
  `manguito types` run after upgrading writes the file; until then nothing
  changes. (Writing it can surface real type errors in existing resolvers; that
  is the point, and the changeset says so.)

## Decisions taken with the maintainer

1. **Generated, committed file.** The types live in a file Manguito writes and
   the project commits, like Next.js's `next-env.d.ts`. CI type-checks with no
   generation step, and a PR's diff shows type changes beside the schema change.
2. **Module augmentation (approach A).** Core exports an empty interface; the
   generated file adds the project's schemas to it with
   `declare module '@bobbykim/manguito-cms-core'`. `programmaticField`'s types
   read that interface. Considered and rejected:
   - **B. A generated typed wrapper that resolvers import instead.** Every
     resolver's import changes, and the file becomes runtime code.
   - **C. Generated record types passed by hand**
     (`programmaticField<BlogPostRecord>(...)`). Nothing ties the type to the
     `schema` string, so a wrong pairing compiles.
3. **Not `ctx.get<T>()`.** See Intent.

## The design

### Core: the interface and the typed signatures

Core (`packages/core/src/programmatic/defineProgrammaticField.ts`) exports an
empty interface that the generated file augments:

```ts
export interface ManguitoSchemas {}
```

Each entry is keyed by the schema's registry name, the same string the `schema`
option takes today and `validateResolverBindings` looks up (`content--blog_post`,
`taxonomy--daily_post`). It carries three members:

```ts
'content--blog_post': {
  record: { id: string; slug: string; blog_title: string; blog_desc: string | null; /* … */ }
  programmatic: 'blog_summary' | 'external_post'
  matchable: 'id' | 'slug' | 'ext_id'
}
```

`programmaticField`'s option and context types become generic over the schema
name. Requirements on the types (the exact type-level shape is the builder's):

- When `ManguitoSchemas` has no keys, every type resolves to today's: `schema`
  and `field` are `string`, `ctx.get(name: string): unknown`, `ctx.record` and
  batch records are `Readonly<Record<string, unknown>>`, and
  `batch.match.field` is `string`.
- When it has keys, `schema` is one of them, `field` is that entry's
  `programmatic`, `ctx.get`'s argument is a key of that entry's `record` and its
  result that key's type, `ctx.record` is `Readonly<record>`, `batch.fetch`
  receives `readonly Readonly<record>[]`, `batch.map`'s `ctx` is typed the same
  as the resolver's, and `batch.match.field` is that entry's `matchable`.
- The four existing overloads keep their `returns` behaviour: the resolver's and
  `map`'s return type and `fallback` still come from `returns` when it is set.
- Field names are the schema's, unchanged (`blog_title`, not a camelCased form).
- `ProgrammaticFieldDefinition`, which api reads, stays non-generic.
  `ResolverContext` with no type argument stays assignable from what api's
  `buildContext` builds.

### The record's value types

The record a resolver reads is the row projected to the schema's **current**
field names, with media resolved (REST: `projectRow` in
`packages/api/src/routes/content.ts`; GraphQL: `buildProgrammaticRecord` in
`packages/api/src/graphql/resolvers.ts`). The generated `record` type has one key
per system field (`system_fields`) and one per field that is neither
`programmatic` nor `removed`.

A field gets `| null` when its database column is nullable. That is the
column's nullability, not the parsed `nullable`: an optional boolean is
`NOT NULL`, so it is plain `boolean`. `base_path_id` is a system field on
content types and is in the record. Value types:

| Field type | Type | Note |
|---|---|---|
| `text/plain`, `text/rich` | `string` | |
| `integer` | `number` | |
| `float` | `string` | A decimal reads back as text, `"4.5000"` (see the header of `packages/api/src/openapi/field-schemas.ts`). |
| `boolean` | `boolean` | |
| `date` | `string` | Postgres text, not an ISO string. |
| `enum` | union of its string literal values | From the field's allowed values; `string` if none. |
| `image`, `video`, `file` | `MediaValue \| Omit<MediaValue, 'reference_count'>` | REST media carries `reference_count`; GraphQL media objects do not. |
| `reference` | `unknown` | REST hands over the id, or the row with `?include=`; GraphQL hands over the id, or the row when a sibling loader resolved it. |
| `paragraph` | `unknown` | REST hands over ids, or rows with `?include=`; GraphQL has the field only if a loader ran first. |

System fields map by `db_type` the same way (`uuid` and timestamps are
`string`, `boolean` is `boolean`). Timestamps and dates reach resolvers as
Postgres text (for example `2026-12-14 18:26:02.434881`), not ISO strings.

The builder must confirm every row by tracing what each surface puts in the
record, not by reading this table. Where a row here is wrong, the code wins and
the table is corrected in the docs.

### Matchable names

`matchable` lists exactly what `validateResolverBindings` accepts
(`packages/api/src/programmatic/resolve.ts`): `id`, `slug` on a content type, and
any non-removed field whose type is in `MATCHABLE_FIELD_TYPES`. The generator
must not keep its own copy of that rule. **Call:** move the rule into core as an
exported function (say, the matchable names of a parsed content or taxonomy
type). Both api's startup check and cli's generator call it. It's a fact about
parsed schemas, which core owns, and it adds no dependency (the core rule in
AGENTS.md is about npm dependencies).

### The generated file

- **Path:** `src/manguito-env.d.ts` in the project, fixed. (The sandbox's
  tsconfig already includes `src`.)
- **Content:** a header comment saying it is generated by Manguito, should be
  committed and must not be edited or reformatted by hand;
  `import '@bobbykim/manguito-cms-core'` so the file is a module; then the
  `declare module` block. Output is deterministic: schemas and keys sorted, so a
  regeneration without schema changes is byte-identical.
- **Formatting:** the generator emits 2-space indentation, single quotes, no
  semicolons, LF line endings, and a trailing newline (the repo's own style), so a
  project formatter usually leaves it alone. Projects that reformat it anyway can
  add it to their formatter's ignore file (documented).
- **Generator:** a pure function from the parsed registry to the file's text, in
  `packages/cli/src/codegen/` beside the other generators.

### Who writes and checks it

| Command | Behaviour |
|---|---|
| `manguito dev` | Writes the file at startup and on every schema reload that passes its checks (the step that regenerates `.manguito/`). Writes only when the content changed, so editors don't see churn. |
| `manguito types` (new) | Parses the schemas and writes the file. For CI-less edits, fresh clones that need regenerating, and projects that don't run `dev`. |
| `manguito validate` | Fails when the file exists but differs from what would be generated, with a message suggesting `manguito types`. The comparison ignores line-ending differences (CRLF vs LF) and nothing else: any other difference, a missing or extra schema included, fails. When the file is missing, it prints a warning suggesting `manguito types` and does not fail. |
| `manguito build` | Unchanged. The types don't affect runtime. |

`manguito types` and `validate` also warn when the project's `tsconfig.json`
doesn't load the file. The check resolves the tsconfig with TypeScript's own
API (`ts.parseJsonConfigFileContent`) and looks for `src/manguito-env.d.ts` in
the resulting file list, so `include` globs, `exclude`, `files` and `extends`
count exactly as they do for `tsc`. It follows `references` too, so a
solution-style root with `"files": []` counts when a referenced project loads
the file. TypeScript lists only files that exist, so
the check is skipped while the file is missing: `validate`'s missing-file
warning covers that case, and `types` runs the check after writing the file.
Without the warning, an existing project whose tsconfig skips `src` would get a
file nothing reads, and nothing would say so.

Per AGENTS.md, each message that suggests a fix needs a test that applies the fix
and shows the error or warning clears.

### Workflow

The schema comes first, as it already must: startup rejects a resolver whose
field the schema doesn't declare. With `manguito dev` running, saving the schema
regenerates the file, so the field is typed by the time the resolver is written.
Without `dev`, run `manguito types` after editing the schema. Until then,
`field` fails to type-check with TypeScript's own error, and `validate` reports
the stale file. The docs state this order.

### Scaffold and sandbox

- `create-manguito`'s `tsconfig.json.template` includes only
  `manguito.config.ts` today, so resolver files under `src/programmatic` are not
  type-checked in a new project. Add `src` to its `include`.
- The sandbox commits its generated `src/manguito-env.d.ts`, and
  `apps/sandbox/src/programmatic/blog-summary.ts` drops its `String(...)`
  workaround where the types now make it unnecessary.
- **The real-project check.** Module augmentation applies only if the file
  augments the same copy of core the resolvers import. The sandbox gets a
  type-level test (for example a resolver file under `apps/sandbox/tests` with
  `// @ts-expect-error` on `ctx.get('blog_titel')` and on an unknown `schema`).
  The sandbox's `typecheck` runs it. If augmentation silently stops applying, the
  `@ts-expect-error` lines become unused and `tsc` fails. That's the test's
  mutation: delete the generated file, or point it at another module, and the
  sandbox typecheck goes red.

### Docs

- `docs/programmatic-fields.md`: a "Typed `ctx`" section (what's typed, the
  committed file, `manguito types`, the tsconfig `include`), and the `ctx.get`
  row updated.
- The CLI docs that list commands gain `manguito types`.
- An ADR under `docs/adr/cli/` records the committed-generated-file decision.

### Changesets

- core: minor (`ManguitoSchemas`, typed `programmaticField`).
- cli: minor (`manguito types`, `dev` writes the file, `validate` checks it).
  Notes that the first generation can surface type errors in existing resolvers.
- create-manguito: patch (tsconfig `include`).

## Left to the builder

- The type-level implementation in core, within the requirements above.
- The `reference` and `paragraph` rows, by tracing both surfaces.
- The media object type's exact fields, from the public OpenAPI media schema.
- How `dev` compares old and new content before writing.
- The exported matchable function's name and signature in core.
