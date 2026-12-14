---
'@bobbykim/manguito-cms-api': minor
---

Typed programmatic fields in GraphQL and OpenAPI, and batch resolvers that fetch many items with one upstream call.

**Breaking:** GraphQL list queries that select a programmatic field without `on_list: true` now return `null` with a `PROGRAMMATIC_NOT_ON_LIST` warning in `extensions.warnings`. Set `on_list: true` to keep the old behaviour.
