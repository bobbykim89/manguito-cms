---
'@bobbykim/manguito-cms-api': minor
---

Public taxonomy collections take the same query options as content lists: `sort_by`, `sort_order`, `filter[...]` and `include`, checked against the served version's own field names. The single-term route takes `include`. GraphQL taxonomy lists take `sortBy`, `sortOrder` and `filter`, and the public OpenAPI document describes the new parameters and their errors.
