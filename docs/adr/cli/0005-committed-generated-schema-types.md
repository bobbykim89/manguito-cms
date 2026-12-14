---
status: accepted
---

# Schema types for programmatic resolvers live in a committed `src/manguito-env.d.ts`

`manguito dev` and `manguito types` write `src/manguito-env.d.ts` from the parsed schemas. The project commits it. The file augments `ManguitoSchemas`, an empty interface in `@bobbykim/manguito-cms-core`, with `declare module`, and `programmaticField` reads that interface to type `schema`, `field`, `ctx.get`, `ctx.record` and `batch.match.field`. Resolver files keep importing `programmaticField` from core and do not change. `manguito validate` fails when the file exists but differs from what the schemas generate, and only warns when it is missing.

## Context

Typing `ctx.get('blog_title')` needs the schema registry, and the registry exists only at runtime: it is parsed from JSON schema files. TypeScript has to see the result as types. `.manguito/`, where `dev` already writes generated artifacts, is gitignored, so a fresh clone or a CI job has no types until something regenerates them.

## Considered Options

- **Generate into `.manguito/` (gitignored)** — rejected: CI would need a generation step before `tsc`, and a pull request would not show the type change beside the schema change.
- **A generated typed wrapper that resolvers import instead of core** — rejected: it changes every resolver's import and makes the generated file runtime code.
- **Generated record types passed by hand (`programmaticField<BlogPostRecord>(...)`)** — rejected: nothing ties the type to the `schema` string, so a wrong pairing compiles.
- **`ctx.get<T>()`** — rejected: a generic that only shapes the return type is a cast under another name.
- **Fail `validate` when the file is missing too** — rejected: a project upgrading from before this feature, or one that opts out, would break. Without the file every type is the untyped form, as before, so a warning is enough.

## Consequences

- A generated file lives in git, like Next.js's `next-env.d.ts`. Reviewers see type changes beside schema changes.
- `validate` guards staleness. CI runs it, so a schema edit without a regenerated file fails the build. The comparison ignores CRLF and nothing else.
- A formatter that rewrites the file makes `validate` report it stale. The docs tell projects to add it to the formatter's ignore file.
- The types are only as good as the module augmentation: it applies only if the file augments the same copy of core that resolvers import. The sandbox type-checks its resolvers to catch that.
- `manguito types` and `validate` load the project config, so they need `DB_URL` set. They make no database connection.
- The first generation can surface real type errors in existing resolvers. That is intended.
- Value types follow the code, not the schema alone: `| null` follows the column's nullability, dates and timestamps are Postgres text, and `reference` and `paragraph` are `unknown` because REST and GraphQL hand over different things.
