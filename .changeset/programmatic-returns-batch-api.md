---
'@bobbykim/manguito-cms-api': minor
---

Typed programmatic fields in GraphQL and OpenAPI, and batch resolvers that fetch many items with one upstream call.

**Breaking:** GraphQL list queries that select a programmatic field without `on_list: true` now return `null` with a `PROGRAMMATIC_NOT_ON_LIST` warning in `extensions.warnings`. The same applies to any row reached through a relation, including under a single-item query (for example `post(slug:) { author { bio } }`): only the row a single-item root query returns resolves a field without `on_list`. Set `on_list: true` to keep the old behaviour.

REST keeps its shared limit of 10 per-item resolver calls in flight per list.

A batch field matches on `id`, `slug`, or a `text/plain`, `integer` or `enum` field. `float` fields and removed fields are rejected at startup, as is a `batch` without a `fetch` function. A programmatic field on a paragraph type stays `null` in GraphQL without a warning.
