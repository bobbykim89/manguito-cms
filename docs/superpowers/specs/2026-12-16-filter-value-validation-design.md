# Filter values are checked against their column type

**Status:** Draft, awaiting approval (branch fix/filter-value-validation).
**Size:** Small change. Fixes [#173](https://github.com/bobbykim89/manguito-cms/issues/173).

## Why

A filter whose value can't fit its column reaches Postgres and comes back as a
500 `INTERNAL_ERROR`, though the mistake is the client's. A consumer who sends
`filter[id]=not-a-uuid` or `filter[count]=1.5` should get a 400 that names the
field and the format it expects, so they can fix the request themselves.

## What exists today

- `parseFilters` in `packages/api/src/routes/query-params.ts` checks filter
  field names only. Values leave it as raw strings, arrays of strings, or
  `{ gt, gte, lt, lte }` objects of strings.
- `buildConditions` in `packages/api/src/repositories/content.ts` binds each
  value as a query parameter (`= $1`, `IN (...)`, `> $1`), so Postgres casts
  the string to the column's type and raises 22P02 / 22007 / 22008 / 22003 when
  it can't. `errorHandler` maps none of those, hence the 500.
- `parseFilters` has two callers: `createPublicQueryParser` in
  `packages/api/src/routes/public-query.ts` (public content and taxonomy lists)
  and `parseListQuery` in `packages/api/src/routes/admin/content.ts` (admin
  lists). Both have the bug; the issue named only the public routes.
- GraphQL: `filterInputForField` in `packages/api/src/graphql/filters.ts` already
  types integer (`IntFilter`, GraphQLInt), float (`FloatFilter`) and boolean
  (`BooleanFilter`) values, so graphql-js rejects bad ones before a resolver
  runs. The gaps are `IDFilter` (system `id` and `reference` fields, GraphQLString)
  and `DateTimeFilter` (`DateTimeScalar`, whose `parseValue` accepts any string).
  `translateFilters` turns the argument into the repository's map;
  `collectionResolver` in `packages/api/src/graphql/resolvers.ts` calls it and
  already throws `codeError('INVALID_PAGINATION', ...)` for bad pagination.
- Postgres is lenient: `yesterday`, `Jan 1 2026`, `yes` (boolean) and a uuid in
  braces all cast today (checked against the test database on 2026-12-15). Inputs
  that fail include `2026-02-30`, `1.5` and `99999999999` on an integer, `maybe`
  on a boolean and `not-a-uuid`.
- A column's type is `db_column.column_type` (`DbColumnType` in
  `packages/core/src/registry/types.ts`: uuid, varchar, text, integer, decimal,
  boolean, timestamp) for schema fields, and `db_type` for system fields
  (`id` uuid, `slug` varchar, `base_path_id` uuid, `published` boolean,
  `created_at` / `updated_at` timestamp).

## Goals

- A filter value that doesn't match its column type's documented format gets a
  400 with the new code `INVALID_FILTER_VALUE`, on public content lists, public
  taxonomy lists, admin lists and GraphQL collections.
- The message names the field as the client sent it (the version's label on
  REST, the camelCase name on GraphQL) and the expected format.
- Every value in an `in` list and every `gt` / `gte` / `lt` / `lte` operand is
  checked, not only `eq`.

## Non-goals

- Enum fields are varchar columns; a value outside the enum's options can't 500,
  so it isn't checked here.
- A timestamp with an offset (`+05:00`) is accepted, as today. The columns are
  `timestamp` without time zone, so Postgres drops the offset. That predates
  this fix and isn't changed by it.
- The GraphQL schema doesn't change: no new scalars, and `IDFilter` stays a
  String input.

## Anti-goals

- Rejecting a value Postgres would accept without documenting the format. Every
  accepted format is written down in the error message and the docs.
- The admin panel breaking. Its only filter (`filter[id]` from
  `ReferenceSelect.vue`) sends stored uuids, which are canonical.

## Decisions

**Strict, documented formats** (maintainer's choice, over "reject only what
Postgres rejects"). This is a small breaking change: `yesterday`, `Jan 1 2026`,
`yes`/`no`/`t`/`f`/`1`/`0` booleans and braced or unhyphenated uuids, which
work today, will get a 400. The changeset says so.

| Column type | Accepted | Message names |
| --- | --- | --- |
| uuid | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`, hex, any case | a UUID |
| timestamp | `YYYY-MM-DD`, or that plus `T` or a space, `HH:MM`, optional `:SS`, optional `.` and 1–6 fraction digits, optional `Z` or `±HH:MM`; the date and time must exist (no `2026-02-30`, no `24:00`) | an ISO 8601 date or date-time, such as `2026-01-31` or `2026-01-31T09:30:00Z` |
| integer | optional `-`, digits, within −2147483648..2147483647 | a whole number in Postgres's integer range |
| decimal | optional `-`, digits, optional `.` and digits (no exponent, no `NaN`) | a decimal number, such as `12.5` |
| boolean | `true` or `false` | true or false |
| varchar, text | anything | (never rejected) |

The space separator is accepted because `createdAt`, `updatedAt` and date fields
read back as Postgres timestamp text (`YYYY-MM-DD HH:MM:SS[.ffffff]`, per
`DateTimeScalar`'s description); a client must be able to filter with a value it
just read.

**One validator, called at each parse point** (maintainer's choice). The other
approaches considered:

- *A: one validator, called where each request is parsed* (chosen). A pure
  function checks a raw value against a `DbColumnType` and returns a Result.
  `parseFilters` uses it for REST (public and admin); `translateFilters` uses it
  for GraphQL. Each caller still holds the name the client sent, so the message
  names it.
- *B: check in `buildConditions`.* One place, but the repository sees only
  storage columns, so on a versioned type the message would name a column the
  client never sent, and it would make a thrown backstop the primary check.
- *C: GraphQL-native `UUID` scalar and a strict `DateTime`.* Idiomatic, but it
  changes the schema: a query declaring `$id: String` for an `IDFilter` stops
  validating. REST would still need A.

**New error code.** `INVALID_FILTER_VALUE` is added to `ErrorCode` in
`packages/core/src/errors.ts` and mapped to 400 in `ERROR_STATUS_MAP`
(`packages/api/src/middleware/error.ts`), so clients can tell a bad value from a
bad field name.

**Which type a label has.** REST: the label goes through `columnFor` to its
storage column, and the type is the storage column's type in the type's current
definition, since storage is always current's. That includes fields marked
`removed`, which a pinned version may still expose. System fields use `db_type`.
GraphQL: the same, from the label `nameMap.toSchema` recovers.

**GraphQL errors.** `translateFilters` returns a Result, not a thrown error
(ADR 0001); `collectionResolver` turns its failure into
`codeError('INVALID_FILTER_VALUE', message)`, as it does for pagination.

## Constraints

- Each message suggests a fix, so each column type gets a test where a value in
  the documented format passes on the same route (AGENTS.md: an error message
  that suggests a fix needs a test proving the fix clears it).
- Tests run against the real test database, so a 400-vs-500 assertion proves the
  value never reached Postgres.
- Docs and the OpenAPI documents list the new code: the 400 lists for the public
  content and taxonomy list routes in `public-document.ts`, `LIST_400` in
  `admin-document.ts`, and the codes paragraph in `docs/graphql.md`. The accepted
  formats go into `docs/graphql.md`'s filter section and, for REST, the `filter`
  parameter's description in `listQueryParams`
  (`packages/api/src/openapi/document-parts.ts`), which is the only
  consumer-facing description of `filter[...]` (`docs/phase-05.md` is a build
  record, not consumer docs).
- Changesets: core (the new `ErrorCode` member) and api (the fix), with the
  breaking inputs listed under an upgrade note.

## Left to the builder

- Module name and location for the validator, and the exact Result shapes that
  `parseFilters` and `translateFilters` return.
- Exact message wording, within the table above.
- Whether an integer operand on GraphQL (already a JS number) skips the check
  or passes through it.
