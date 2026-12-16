# The GraphQL handler builds current's field-key maps itself

**Status:** Draft, awaiting approval (branch fix/graphql-handler-current-maps).
**Size:** Small change. Fixes [#165](https://github.com/bobbykim89/manguito-cms/issues/165).

## Why

`createGraphQLHandler` is public (`@bobbykim/manguito-cms-api/graphql`). A
programmatic resolver reads its record in the working schema's (current's)
labels on every version, which the handler arranges with current's field-key
maps. Called directly with a version projection and no `currentFieldKeyMaps`,
the handler falls back to the version's own maps
(`versioning.currentFieldKeyMaps ?? fieldKeyMaps` in `handler.ts`), so a
resolver written against current reads that version's names and gets
`undefined` for a renamed field. `createCmsApp` always passes the maps, so only
direct callers are hit.

## What exists today

- `createCmsApp` (`packages/api/src/app.ts`) builds the top-level `fieldKeyMaps`
  from the registry alone: `createFieldKeyMap(type.fields)` for every content,
  taxonomy and paragraph type. It passes them to each GraphQL mount as
  `currentFieldKeyMaps`, and also uses them for `buildProjectors` and the REST
  programmatic projectors.
- `createGraphQLHandler(registry, repos, fieldKeyMaps, resolver, db, options, versioning)`
  already receives `registry`, so it has everything needed to build those maps.
- The only callers that pass `currentFieldKeyMaps` are `app.ts` and the
  plan docs of the column-as-identity work (`command grep -rn currentFieldKeyMaps`).

## Decision

**The option is removed and the handler always builds the maps** (maintainer's
choice), over keeping it as an override (no legitimate use, so it could only be
passed wrong) or throwing when it's missing (the maps are derivable, so a throw
asks the caller for something the handler can work out).

- A new exported helper in `packages/api/src/field-keys.ts`,
  `createCurrentFieldKeyMaps(registry: SchemaRegistry): Record<string, FieldKeyMap>`,
  builds the maps exactly as `app.ts` does today. `app.ts` and `handler.ts` both
  call it, so the two can't drift.
- `createGraphQLHandler` drops `currentFieldKeyMaps` from its `versioning`
  parameter and passes `createCurrentFieldKeyMaps(registry)` to
  `buildGraphQLSchema` in its place.
- This is a small breaking change for a direct caller that passes
  `currentFieldKeyMaps`: a TypeScript excess-property error until the line is
  deleted. The api changeset (minor) says so in an upgrade note.

## Goals

- A direct `createGraphQLHandler` call with a projection and no extra option
  gives programmatic resolvers current's labels, as `createCmsApp` does.
- `createCmsApp`'s behaviour doesn't change: it builds the same maps through the
  shared helper.

## Non-goals

- The `fieldKeyMaps` parameter (the served version's own maps) stays a caller
  input: it differs per version and the caller builds it from the projection.
- No change to REST, where `createCmsApp` already owns every map.

## Tests

- A test that calls `createGraphQLHandler` directly with a v1 projection that
  renames a field, and no current maps, and shows a programmatic resolver
  written against current's label reads the value. It fails on master, where
  the resolver gets `undefined`.
- The existing `column-identity.integration.test.ts` test "GraphQL: a resolver
  written against current works on v1" keeps passing; its MUTATION comment is
  updated, because the line it names no longer exists.

## Docs

- Remove the `createGraphQLHandler` entry from `docs/v2/backlog.md` §1 (§1 then
  has no entries) and from the "Deferred" list in
  `docs/v2/schema-versioning.md`.

## Left to the builder

- Whether the new test drives the handler through a Hono app or `handler` alone,
  and which fixture it reuses (the column-identity fixture already has a
  renamed field and resolvers written against current).
