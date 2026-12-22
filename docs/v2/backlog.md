# v2 Backlog

**Status:** Living document. Last checked against the code on 2026-12-22, after
the `-core` 0.15 / `-api` 0.13 / `-cli` 0.16 release.

Every design in this folder has been delivered. What remains is spread across
the "Deferred", "Limitations" and "Non-goals" sections of those designs, the
user guides, and the README's "Planned for v2+" list. This page gathers it in
one place. It doesn't replace the source:
each item links to where it was recorded, and taking one up still follows the
usual design → plan → implementation cycle.

When an item ships, delete it here and update the source document's limitation
or deferral note in the same pull request.

## How the items are grouped

1. **Gaps in existing behaviour** — small fixes to what ships today.
   [schema-versioning.md](schema-versioning.md#deferred) asks that each of its
   deferrals get its own design if taken up; for these, a short spec is enough.
2. **Security** — needs a design before any code.
3. **Feature candidates** — each a design of its own. Taken up when a user
   needs it, not in list order.
4. **Housekeeping** — tooling and repo hygiene.
5. **Not planned** — recorded so they aren't proposed again without a reason.

## 1. Gaps in existing behaviour

Nothing open. #165 was fixed by building current's field-key maps inside
`createGraphQLHandler`, so a direct call can no longer be handed a version's
maps in their place.

## 2. Security

Nothing open. Gated media serving (#166) was closed as accepted: media
addresses stay public because writers paste them into content. The public
media list, which handed out every address, was removed
([ADR api/0017](../adr/api/0017-no-public-media-routes.md)), and adapters can
serve media from your own domain with `public_url`
([ADR api/0016](../adr/api/0016-media-url-built-on-read.md)).

## 3. Feature candidates

### Programmatic fields

From [programmatic-fields-design.md §8](programmatic-fields-design.md) and the
[user guide's "Limitations (v1)"](../programmatic-fields.md#limitations-v1):

- **A size-bounded cache.** `cache: { ttl }` keeps one entry per item in a
  per-process `Map` (`packages/api/src/programmatic/resolve.ts`), and nothing
  removes an expired entry: it is only overwritten when that item is read
  again. A long-running server (`manguito start`) grows by one entry per item
  ever read, per cached field. A size limit, such as least-recently-used
  eviction, needs no new dependency. The smallest item in this group, and
  closest to a fix.
- **A shared cache.** Each process has its own cache, so on Lambda every
  instance starts empty and calls the upstream once per TTL on its own. An
  optional cache adapter (Redis, DynamoDB or similar), configured like the
  storage adapters, would share it. Needs a design for the adapter interface,
  what is serialised, and what happens when the cache can't be reached.
- **Request context in `ctx`** (the authenticated user, query parameters), for
  personalised values. The cache key is `schema::field::itemId`, so a value
  that depends on the request needs its own key or no cache. The public API
  has no signed-in readers today.
- **`ctx.resolve` for relations.** `ctx` sees only the record's own data, and
  relations are bare ids. Resolving them adds database queries inside
  resolvers, and a cached value would not change when the related record is
  edited.
- **Programmatic fields on paragraph types** (nested resolution).
- **Dotted `match.key` paths** into a nested key of the batch response.
- **Stored computed columns** (materialise on write), which could then be
  filtered and sorted on. The design rejected this for programmatic fields;
  it would be a separate field kind.

### GraphQL

From the [GraphQL user guide, "Limitations"](../graphql.md#limitations):

- Cursor (Relay-style) pagination. Today's is offset pagination.
- A GraphQL endpoint for the admin API.
- Structured rich text. `text/rich` is a `String` today; a `JSON` scalar or a
  dedicated type was deferred in
  [graphql-implementation-design.md](graphql-implementation-design.md).

### Schema versioning

From [schema-versioning.md, "Deferred"](schema-versioning.md#deferred) and the
[user guide's "Known limitations"](../schema-versioning.md#known-limitations):

- Versioning paragraph types.
- A versioned OpenAPI document, so a generated client can target a pinned
  version ([ADR api/0012](../adr/api/0012-multi-version-public-api.md) currently
  lists only the working schema's paths).
- A support window, with a `Sunset` header.
- A union `/graphql` exposing every live version's fields.
- A smoke test that creates a version in `apps/sandbox` and exercises both
  route sets.

### OpenAPI

- A browsable docs page (Swagger UI, Scalar or similar). Phase 5 deferred it to
  v2, and [openapi-docs.md, "Non-goals"](openapi-docs.md) deferred it again.

### Storage

- Azure and GCP storage adapters, "Planned v2+" in
  [phase-01.md](../phase-01.md) and the README.

### From the README's "Planned for v2+" list

Product-level items from [README.md](../../README.md#planned-for-v2). None has a
design yet.

- **MongoDB adapter.** The config type already accepts `db.type: 'mongodb'`
  (`packages/core/src/config/types.ts`), and `defineConfig` skips migrations
  for it, but no adapter exists.
- **Draft and publish workflow** beyond today's `published` flag, such as
  scheduled publishing or revisions.
- **Webhooks on content change.**
- **Multi-language content (i18n).**
- **Custom role definitions.** The five system roles are fixed today.
- **Plugin or extension system.**

## 4. Housekeeping

Nothing open. The repository's invalid-include throw (#168) was recorded as
conforming in [ADR 0001](../adr/0001-throw-vs-result-boundary.md).

## 5. Not planned

- **GraphQL mutations and subscriptions.** The public API is read-only by
  design, REST and GraphQL alike; writes go through the authenticated admin
  REST API ([GraphQL user guide, "Limitations"](../graphql.md#limitations)).
  Revisit only if a public write surface is designed first.

## Suggested order

1. The size-bounded programmatic cache: small, and it stops a long-running
   server's memory from growing without limit.
2. One feature, chosen by need. The one that fits the project's own
   priorities: the shared programmatic cache (Lambda).

Everything else waits until someone asks for it, as the versioning design
already says of its own deferrals.
