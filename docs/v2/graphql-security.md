# GraphQL Module — Security & Damage Control

**Date:** 2026-07-18
**Status:** Delivered. User guide: [`../graphql.md`](../graphql.md). Open items: [backlog](backlog.md).

Back to the [index](./graphql-module.md).

GraphQL trades REST's fixed, enumerable routes for client-authored queries. That
flexibility is the value proposition and the risk. This document records the
protective posture the module ships with.

---

## 1. The new risk surface

Compared to the REST public API, a GraphQL endpoint introduces abuse vectors that
**do not exist today**:

- **Unbounded nesting.** Relations resolve as nested fields
  ([schema-mapping §4](./graphql-schema-mapping.md#4-relations-as-nested-fields)),
  so a hostile query can traverse `posts → author → posts → author → …` deeply,
  amplifying work far beyond any single REST route.
- **Alias batching.** One HTTP request can alias the same expensive field many
  times, multiplying cost while looking like a single request to naive rate
  limiting.
- **Cost amplification.** A syntactically small query can fan out into a very
  large result set.

The dataloader mitigates the classic N+1 case, but it does not bound total query
*cost* — a deeply nested or alias-heavy query still does a lot of work. Explicit
limits are therefore mandatory, not optional.

---

## 2. Protective posture (shipped by default)

The module ships **depth + complexity limiting** enabled by default,
config-overridable:

| Control | Default | Override |
|---------|---------|----------|
| Max query depth | e.g. `8` | `graphql.maxDepth` |
| Max query complexity / cost | e.g. `1000` | `graphql.maxComplexity` |
| Alias / directive count caps | on | (built-in) |
| Route rate limiting | reuse in-process limiter | inherits api `rateLimit` config |
| Introspection | dev-only | `graphql.graphiql` / env |
| GraphiQL explorer | dev-only | `graphql.graphiql` |

### Depth, complexity, alias limits

Implemented with **GraphQL Armor**, an envelop/Yoga plugin suite covering max
depth, cost/complexity, alias count, and directive count in one place. It plugs
into Yoga natively. Defaults are conservative and overridable per the config
table above. Rationale and the hand-rolled alternative are in
[graphql-decisions.md](./graphql-decisions.md#d6).

### Rate limiting

The `/graphql` route reuses the existing **in-process rate limiter**
([ADR api/0005](../adr/api/0005-in-process-rate-limiting.md)) applied at mount
time in `app.ts`. GraphQL requests count against the same limiter as public list
endpoints. Because a single GraphQL request can be far more expensive than one
REST call, depth/complexity limits — not request count alone — are the primary
defense; rate limiting is the second layer.

### Introspection and GraphiQL

Both are **enabled in development and disabled in production by default**.
Introspection exposes the full schema shape; GraphiQL is an interactive explorer.
Neither should be publicly reachable in production unless the operator explicitly
opts in via `graphql.graphiql`. Yoga makes both toggleable.

**GraphiQL requires a scoped CSP exception.** The explorer loads its UI from
`https://unpkg.com`, boots via inline scripts, and runs Monaco editor workers
fetched from that CDN off `blob:` URLs — all blocked by the app-wide strict
policy. When (and only when) `graphiql` is enabled, `createCmsApp` passes
`graphiqlPath: '/graphql'` to the security-headers middleware, which relaxes
`script-src`/`style-src`/`connect-src`/`worker-src` for that path **and its
subtree** (`/graphql/v1`, …), so the explorer also boots on every versioned
GraphQL endpoint. A same-prefix sibling that is not actually under it (e.g.
`/graphqlfoo`) keeps the strict policy. Every route outside that subtree — the
admin SPA and the REST API — keeps the strict policy too. Because `graphiql`
defaults off in production, the exception does not exist there unless
deliberately enabled. Recorded in
[ADR api/0010](../adr/api/0010-config-driven-csp.md).

---

## 3. Published-only guarantee (inherited, not reimplemented)

The single most important security property is that **the public GraphQL surface
can never return draft content**. This is guaranteed *structurally*, the same way
REST guarantees it:

- Every GraphQL resolver reads through **`publicRepos`** — the published-only
  repositories constructed once in `createCmsApp` (`app.ts:140`). These repos are
  the same physical objects the public REST routes use.
- There is **no argument, filter, or nested traversal path** that reaches the
  admin repos or bypasses the `published: true` constraint. The module never
  receives a reference to the admin repositories.
- This inherits [ADR api/0002](../adr/api/0002-public-admin-split.md) — "drafts
  never leak to the public API" — rather than re-deriving it. There is no second
  copy of the draft-visibility logic to get wrong.
- The guarantee extends to **nested relation targets, at every level of
  traversal**: `resolveRelationField` (shared by GraphQL dataloaders and the REST
  `?include=` path in `relations.ts`) takes an opt-in `publishedOnly` flag. Public
  callers — the GraphQL dataloaders and the public REST repos — always pass
  `publishedOnly: true`, so `reference` and `junction` target-row SELECTs add
  `AND published = true`; a draft target resolves to `null` (reference) or is
  excluded from the list (junction), no matter how deep the nesting. Admin reads
  through the same resolver with the flag left `false` (the default), so drafts
  remain visible there, unfiltered, exactly as before.

The GraphQL endpoint is, like the rest of `/api/*`, **unauthenticated**. It sits
entirely on the public surface; the authenticated `/admin/api/*` surface is
untouched and gains no GraphQL.

### Media addresses (carried over from REST)

Media referenced only by unpublished content remains reachable by its direct
storage address, as ADR api/0002 records for REST. #166 accepted this, and the
public REST API no longer lists media (ADR api/0017). GraphQL has no media
query and never surfaces unpublished content, so it exposes no more than REST
does.

---

## 4. Error handling

GraphQL has its own top-level `errors` array, so failures inside a query surface
there. Where the module produces its own validation failures (bad pagination,
invalid sort/filter fields), it reuses the **REST error codes**
(`INVALID_PAGINATION`, `INVALID_SORT_FIELD`, `INVALID_FILTER_FIELD`) so operators
see consistent diagnostics across both surfaces. Limit violations (depth /
complexity) return a clear, non-leaky error without echoing the offending query
structure.

---

## 5. Summary

The endpoint is opt-in, unauthenticated, query-only, published-only, depth- and
complexity-bounded, rate-limited, and introspection-closed in production. The one
genuinely new risk relative to REST — unbounded query cost — is addressed by
mandatory, on-by-default limits. If the module is not enabled, none of this
surface exists.

---

## Non-live versions

`/graphql/<version>` for a version that is retired or was never cut answers
with GraphQL's own error shape — `errors[]` carrying `VERSION_RETIRED` or
`VERSION_UNKNOWN` in `extensions.code`, alongside `current` and `live` — and
HTTP 200, not the `{ ok, error }` envelope and not the REST surface's 410/404.

A GraphQL client surfaces `errors` from a 200 as readable GraphQL errors but a
4xx as an opaque network error, so the REST codes would hide the one message a
pinned consumer needs. A segment that is not version-shaped falls through
rather than being claimed.

The error **code string** also differs from REST for the same "never cut"
condition: REST answers `VERSION_NOT_FOUND`, GraphQL answers `VERSION_UNKNOWN`.
Deliberate — no shared error-code contract is asserted between the two
surfaces — but worth stating so it is not mistaken for drift.
