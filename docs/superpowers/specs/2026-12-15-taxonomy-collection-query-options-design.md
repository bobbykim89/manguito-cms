# Taxonomy collections take filter, sort and include

**Status:** Approved and implemented (branch fix/taxonomy-query-and-include-result).
**Size:** Small change. Fixes [#164](https://github.com/bobbykim89/manguito-cms/issues/164)
and closes [#168](https://github.com/bobbykim89/manguito-cms/issues/168) as conforming.
Both are listed in [the v2 backlog](../../v2/backlog.md), §1 and §4, which suggests
fixing them together because both concern how `include` reaches the repository.

## Why

Public taxonomy collections accept only `page` and `per_page`, while content-type
collections also take `sort_by`, `sort_order`, `filter[...]` and `include`. A
consumer listing tags or categories can't sort them, filter them or expand their
relations, though a taxonomy type takes the same fields as a content type,
relations included (`parseTaxonomyType` in `packages/core/src/parser/parseSchema.ts`
builds `fields` and `junction_tables` exactly as content types do). The single-term
route has no `include` either. The maintainer wants the known gaps closed before
the next release.

## What exists today

- **REST** (`registerPublicContentRoutes`, `packages/api/src/routes/content.ts`):
  the content list route validates each option against *this version's* names
  before calling the repository: `sortableFieldNames`, `parseFilters` against
  `filterableFieldNames`, and `translateInclude` against `includeNames`. Each
  failure returns a 400 envelope (`INVALID_SORT_FIELD`, `INVALID_FILTER_FIELD`,
  `INVALID_INCLUDE_FIELD`). The taxonomy loop below it calls
  `repo.findMany({ published_only, page, per_page })` and `repo.findOne(id)` only.
- **Repositories:** the public taxonomy repositories come from `makeRepo` in
  `app.ts`, the same factory as content, with `relations`, `sortableColumns` and
  `publishedRelations`. Nothing below the route needs to change.
- **Per version:** `versions.ts` builds a field-key map and projector for every
  content and taxonomy type, so the route reads `projectors[typeName].map` for
  taxonomy exactly as it does for content.
- **GraphQL** (`buildGraphQLSchema` in `packages/api/src/graphql/schema.ts`): the content
  collection field has `sortBy`, `sortOrder` and `filter` args; the taxonomy
  collection field has only `page` and `perPage`. `buildFilterInputType` already
  accepts `ParsedContentType | ParsedTaxonomyType`. GraphQL has no `include`: a
  relation field resolves when a query selects it, for both kinds of type.
- **OpenAPI** (`buildPublicDocument`, `packages/api/src/openapi/public-document.ts`):
  taxonomy collections document `pagination` only; `contentListQuery` and
  `includeParam` take `ParsedContentType`. `listQueryParams` in `document-parts.ts`
  already accepts both types.

## Approaches

For #164 there is one sensible way: lift the content route's option checks into a
helper both loops call, so taxonomy gets the same rules, messages and per-version
behaviour. Copying the checks into the taxonomy loop would let the two drift;
pushing validation into the repository would leak storage columns into messages
(the reason `findMany`'s `INVALID_SORT_FIELD` deliberately names no allowed values).

For #168 the maintainer chose between:

1. **The repository returns a Result** from `findMany`, `findOne` and `findBySlug`,
   for include, sort and filter alike. It changes core's public
   `ContentRepository` interface and every caller, just before a release.
2. **Record the throws as conforming and close the issue** (chosen). The concrete
   repository (`createDrizzleContentRepository`) is not exported; its callers are
   the REST routes, which validate first, and GraphQL, which never passes
   `include` and validates sort and filter through its enum and input types. A
   coded throw that `errorHandler` maps to a 400 envelope is the pattern AGENTS.md
   names as conforming on api request paths. After this change every public route
   reaches the repository through the shared checks.

## Design

- **REST helper.** In `routes/content.ts`, one function per type builds its
  `includeNames`, `filterableFieldNames` and `sortableFieldNames` from the type's
  fields, system fields and this version's field-key map, and returns the parsers
  the routes call. Both loops use it. Taxonomy collections take `sort_by`,
  `sort_order`, `filter[...]` and `include`; the taxonomy item route takes
  `include`. Sortable names follow the existing rule, `SORTABLE_FIELDS` limited to
  what the type can resolve: a taxonomy type has no `title` or `slug` system field,
  so it sorts by `created_at` and `updated_at`, plus `title` when it defines a field
  labelled `title`.
- **Messages.** Error codes and statuses are the content route's. The filter
  message names the kind of type ("does not exist on this taxonomy type" for
  taxonomy); content's message stays as it is today.
- **GraphQL.** Taxonomy collections get `sortBy` (`buildSortFieldEnum`), `sortOrder`
  and `filter` (`buildFilterInputType`), and a `nameMap` that includes system
  fields, as content's does.
- **OpenAPI.** Taxonomy collections document the same query parameters as content
  lists and the same 400 codes; the taxonomy item documents `include` and
  `INVALID_INCLUDE_FIELD`.
- **#168.** ADR 0001 gains a line in Consequences: the content repository's coded
  throws for an invalid include, sort or filter are backstops behind route
  validation, and conform. The issue is closed with that reasoning.
- **Docs.** The backlog loses §1's taxonomy entry and §4's include entry;
  `schema-versioning.md`'s "Deferred" list loses the taxonomy line. A changeset
  for `@bobbykim/manguito-cms-api` (minor: new query options).

## Tests

Each names the mutation it must fail under.

- **REST list, per option:** sorting a taxonomy collection by `created_at desc`
  returns terms newest first (mutation: the taxonomy route ignores `sort_by`);
  `filter[<field>]=x` returns only matching terms (mutation: filters not passed to
  the repository); `include=<relation>` returns the related item expanded, not its
  bare id (mutation: include not passed).
- **REST errors:** an unknown `sort_by`, filter field or include returns 400 with
  its code (mutation: the taxonomy route skips that check, so the repository
  throws or SQL fails).
- **REST item:** `GET` a term with `include=<relation>` expands it (mutation: the
  item route ignores `include`).
- **Versioned:** on an older live version, a taxonomy field renamed since is
  sortable and filterable by its old label (mutation: the helper reads the
  current registry's names instead of the version's map).
- **Content unchanged:** the existing content route tests stay green without edits.
- **GraphQL:** a taxonomy collection query with `sortBy`, `sortOrder` and `filter`
  returns sorted, filtered terms (mutation: the args are declared but not passed
  to the resolver).
- **OpenAPI:** the document lists `sort_by`, `sort_order`, `include` and the
  filter parameters on a taxonomy collection, and `include` on the item (mutation:
  taxonomy keeps `pagination` only).

## Left to the builder

The helper's exact shape and name, the test fixtures (the integration tests'
existing taxonomy type, extended with a relation field if it has none), and where
the version test reuses existing versioned fixtures.
