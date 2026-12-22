# A size limit for the programmatic field cache

**Status:** Draft (2026-12-22), awaiting approval.
**Size:** Small change. From [docs/v2/backlog.md](../../v2/backlog.md), "A
size-bounded cache".

## Why

A programmatic field with `cache: { ttl }` memoises its value per item. The
cache is one `Map` per app: `createCmsApp` calls `createProgrammaticResolver`
once, and that function's closure owns
`const cache = new Map<string, { value: unknown; expires: number }>()`, keyed
`schema::field::itemId` (`packages/api/src/programmatic/resolve.ts`).

Nothing removes an entry. A lookup skips an expired entry, and a later store
for the same key overwrites it, but an item that is read once stays in the map
for the life of the process. A long-running server (`manguito start`, a
container) therefore grows by one entry per item ever read, per cached field,
without limit. Values are often whole upstream responses, so the growth can be
large.

## Goals

- The cache holds at most a configured number of entries, across all fields.
- A project that sets nothing gets a safe default.
- Entries that are still being read survive; entries nobody reads leave first.

## Non-goals

- A cache shared across processes or Lambda instances. That is the separate
  "shared cache" backlog item.
- A limit per field (`cache: { ttl, max_entries }`). Can be added later if
  someone needs it.
- Bounding memory in bytes. Measuring a value's size means serialising it on
  every store; an entry count is the usual compromise.
- The rate limiter's similar growth (`createRateLimitMiddleware` keeps an array
  per IP it has seen). Separate issue.

## Approaches

Who sets the limit:

- **A fixed built-in limit.** Nothing to configure, but no way to tighten it
  for large values or loosen it for many small ones.
- **A project-wide setting with a default.** One knob, set once. A busy field
  can push out a quiet field's entries. **Chosen.**
- **A limit per field.** Finest control, but more to document and no overall
  ceiling unless every field sets one.

How entries leave:

- **Least recently used, written in place.** A JavaScript `Map` keeps
  insertion order, so moving a hit to the end and evicting from the front is a
  few lines with no dependency. **Chosen.**
- **Oldest first, with a periodic sweep of expired entries.** Pushes out
  popular items just for being old, and the sweep needs a timer (awkward on
  Lambda) or a full pass on insert.
- **The `lru-cache` package.** A new api dependency for what the first option
  does in a few lines, and its own TTL handling would duplicate the existing
  one.

## Design

### The setting

It lives in the existing top-level `programmatic` block of `defineConfig`,
next to `dir`:

```ts
defineConfig({
  programmatic: { dir: './src/programmatic', cache: { max_entries: 10_000 } },
  // ...
})
```

- `max_entries` — the most cache entries the process keeps, across every
  programmatic field. Defaults to `10_000`.
- `0` turns caching off: every field resolves on every read, whatever its
  `ttl`.
- Any value that isn't a whole number of 0 or more (negative, fractional,
  `NaN`, `Infinity`) is refused. The message names `programmatic.cache.max_entries`
  and the value given, and says a whole number of 0 or more is expected.

### Where it is resolved and checked

- **core:** `ProgrammaticConfig` gains `cache?: { max_entries?: number }`, and
  `ResolvedProgrammaticConfig` gains `cache: { max_entries: number }`.
  `defineConfig` fills in the default and throws on an invalid value. This is a
  fatal setup error, so a throw is right (ADR 0001). The CLI loads the config
  through `defineConfig`, so `manguito build`, `dev` and `validate` stop before
  anything deploys.
- **api:** `createCmsApp` takes
  `programmatic?: { cache?: { max_entries?: number } }`, mirroring the
  config's shape, and passes it to `createProgrammaticResolver`.
  It applies the same default and the same check, because `createCmsApp` can
  be called without `defineConfig`.
- **cli:** the generated server entries (`appSetup()` in
  `packages/cli/src/codegen/server-entries.ts`) and both `createCmsApp` calls
  in `packages/cli/src/commands/dev.ts` pass `config.programmatic.cache`
  through, as they already do for `config.api.rateLimit`.

### Eviction

Inside `createProgrammaticResolver`:

- **A hit** (an entry that hasn't expired) is moved to the newest end of the
  `Map` (delete, then set).
- **A store** deletes the key first if it is present, then sets it, so the
  entry goes to the newest end. While the map holds more than `max_entries`
  entries, the oldest key (the first in iteration order) is deleted.
- **With `max_entries: 0`,** nothing is looked up or stored.
- Everything else stays as it is today: the key, the `ttl` check on lookup, and
  never caching a failed or timed-out value.

An expired entry that nobody reads again is never moved, so it drifts to the
oldest end and is evicted first. No separate sweep is needed.

Under `manguito dev`, a schema reload builds a new app and so starts with an
empty cache; that is already the case today.

## Tests

Each test names the mutation it must fail under.

- **The limit holds:** with `max_entries: 2` and a cached field, read items
  A, B, C, then A again. A's resolver runs twice. *Mutation: no eviction; A is
  still cached and resolves once.*
- **Least recently used, not oldest first:** with `max_entries: 2`, read A, B,
  A (a hit), then C, then A and B. A resolves once in total and B twice.
  *Mutation: don't move hits to the end; A is evicted instead of B.*
- **The limit counts every field together:** two cached fields on one type,
  `max_entries: 2`; reading one item resolves both, and reading a second item
  evicts the first item's entries. *Mutation: a separate limit per field.*
- **`0` turns caching off:** with `max_entries: 0` and `ttl: 60`, two reads of
  one item run its resolver twice. *Mutation: treat 0 as "no limit".*
- **The default:** `defineConfig({...})` without `programmatic.cache` resolves
  `max_entries` to `10_000`, and so does `createCmsApp` without the option.
  *Mutation: leave the default unset, so the cache is unbounded.*
- **Invalid values are refused, valid ones accepted:** `defineConfig` and
  `createCmsApp` refuse `-1`, `1.5`, `NaN` and `Infinity` with the message
  above, and accept `0` and `10`. The accepted cases prove the message's
  "a whole number of 0 or more" clears the error. *Mutation: no check.*
- **The CLI passes it through:** the generated server entry and both `dev`
  calls give `createCmsApp` the config's `programmatic.cache`.
  *Mutation: leave it out of `appSetup()`.*

## Docs and records

- `docs/programmatic-fields.md`: the "Caching" section describes the limit, and
  "Limitations (v1)" drops "not evicted on a size bound" (the per-process,
  unshared part stays).
- `docs/configuration.md`: a `programmatic` section documenting `dir` and
  `cache.max_entries`. The page has no `programmatic` section today.
- `docs/v2/backlog.md`: remove "A size-bounded cache" and its line in
  "Suggested order".
- Changesets: core minor (new config option), api minor (new `createCmsApp`
  option and the bound), cli patch (passes the setting through).

## Left to the builder

- Whether the check lives in one shared helper or is written in both core and
  api. Core can't import from api, so a shared helper would live in core and be
  exported.
- The exact wording of the refusal message, within the rule above.
