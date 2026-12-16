---
'@bobbykim/manguito-cms-api': minor
---

Public taxonomy collections take the same query options as content lists: `sort_by`, `sort_order`, `filter[...]` and `include`, checked against the served version's own field names. The single-term route takes `include`. GraphQL taxonomy lists take `sortBy`, `sortOrder` and `filter`, and the public OpenAPI document describes the new parameters and their errors.

GraphQL filters no longer list many-to-many references, on content or taxonomy types: such a field has no column, so filtering on it failed with an internal error.

**Upgrade notes:**

- Taxonomy routes used to ignore these parameters. An unknown `sort_by`, filter field or `include` name on a taxonomy list or term now gets a 400 (`INVALID_SORT_FIELD`, `INVALID_FILTER_FIELD`, `INVALID_INCLUDE_FIELD`), as on content lists.
- With GraphQL enabled, each taxonomy type now also owns the GraphQL names `<Type>Filter` and `<Type>SortField`. A schema type or programmatic field that produces one of them, such as a content type `tag_filter` next to a taxonomy `tag`, now stops startup with a named collision error. Rename that schema's machine name segment, or the programmatic field.
