---
'@bobbykim/manguito-cms-api': minor
---

A filter value that doesn't fit its field now gets a 400 `INVALID_FILTER_VALUE` naming the field and the format it expects, instead of a 500 `INTERNAL_ERROR`. This applies to public content and taxonomy lists, admin lists and GraphQL collections (#173). The accepted formats are:

- a UUID (`8-4-4-4-12` hex, any case) for ids and references;
- an ISO 8601 date or date-time for dates and `created_at` / `updated_at` (`2026-01-31`, `2026-01-31T09:30:00Z`, or `2026-01-31 09:30:00` as dates read back);
- a whole number within Postgres's integer range for integers;
- a plain decimal number for floats;
- `true` or `false` for booleans.

The OpenAPI documents list the new code, and the `filter` parameter describes the formats.

**Upgrade notes:**

- Some values Postgres used to accept now get a 400, because the formats are strict and documented:
  - date words and other date styles, such as `yesterday` or `Jan 1 2026`;
  - booleans written `yes`, `no`, `t`, `f`, `1` or `0`;
  - UUIDs in braces or without hyphens.

  Send the documented form instead.
- GraphQL reports a bad filter value as an error with `extensions.code` `INVALID_FILTER_VALUE`. The GraphQL schema itself is unchanged.
