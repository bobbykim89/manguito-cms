---
'@bobbykim/manguito-cms-api': minor
---

A filter value that doesn't fit its field now gets a 400 `INVALID_FILTER_VALUE` naming the field and the format it expects, instead of a 500 `INTERNAL_ERROR`. This applies to public content and taxonomy lists, admin lists and GraphQL collections (#173). The accepted formats are:

- a UUID (`8-4-4-4-12` hex, any case) for ids and references;
- for dates and `created_at` / `updated_at`, a date or date-time written `YYYY-MM-DD[(T| )HH:MM[:SS[.ffffff]]][Z|±HH:MM]`, such as `2026-01-31`, `2026-01-31T09:30:00Z`, or `2026-01-31 09:30:00` as dates read back;
- a whole number within Postgres's integer range for integers, with an optional leading `-`;
- a plain decimal number for floats, such as `12.5`;
- `true` or `false` for booleans;
- for text fields, any text without the character U+0000, which Postgres can't store.

The OpenAPI documents list the new code, and the `filter` parameter describes the formats.

**Upgrade notes:**

- Some values Postgres used to accept now get a 400, because the formats are strict and documented:
  - booleans in any other spelling: `True` or `TRUE` (Python's `requests` sends `str(True)`), `yes`, `no`, `t`, `f`, `1` or `0`;
  - integers with a `+` sign or surrounding spaces, such as `+5`;
  - decimals in exponent form or without a leading digit, and `NaN`: `1e3`, `.5`;
  - date words and other date styles: `yesterday`, `Jan 1 2026`, a lower-case `t` separator;
  - timestamps with more than six fraction digits (for example nanosecond values from Java's `Instant`), or an offset written `+0530` or `+05` rather than `+05:30`;
  - UUIDs in braces or without hyphens.

  Send the documented form instead.
- GraphQL reports a bad filter value as an error with `extensions.code` `INVALID_FILTER_VALUE`. The GraphQL schema itself is unchanged.
