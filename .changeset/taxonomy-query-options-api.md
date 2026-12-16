---
'@bobbykim/manguito-cms-api': minor
---

Public taxonomy collections take the same query options as content lists: `sort_by`, `sort_order`, `filter[...]` and `include`, checked against the served version's own field names. The single-term route takes `include`. GraphQL taxonomy lists take `sortBy`, `sortOrder` and `filter`, and the public OpenAPI document describes the new parameters and their errors.

GraphQL filters no longer list many-to-many references, on content or taxonomy types: such a field has no column, so filtering on it failed with an internal error. A schema whose programmatic field would generate a taxonomy list's `<Type>Filter` or `<Type>SortField` name now gets the named collision error at startup instead of graphql-js's generic one.
