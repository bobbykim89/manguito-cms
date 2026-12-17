# Remove the public media routes

**Status:** Approved (2026-12-17); decision 3 amended the same day, when the
plan found that the app had no not-found handler.
**Size:** Small change. Follows up [#166](https://github.com/bobbykim89/manguito-cms/issues/166).

## Why

Issue #166 was closed as accepted. Media files stay publicly reachable by their
address, because writers paste direct file links into content, and draft-only
files are safe in practice because their storage keys are random UUIDs that
nobody can guess. The public API undoes that safety. `GET /api/media` lists
every media row, with its address, including files that only drafts use and
uploads that were never attached to anything. `GET /api/media/:id` returns any
media item by id. Media embedded in public REST content also carries
`reference_count`, which counts drafts too. A published post whose image shows
`reference_count: 3` tells a reader that other items, possibly unpublished, use
that image.

Nothing needs those routes:

- the admin panel's media library calls the admin routes
  (`<adminPrefix>/api/media`, gated by `media:read`);
- public content and taxonomy reads already embed the full media object for
  each media field;
- GraphQL has no media query, and its `Media` type has no reference count.

## Goals

- A reader of the public API can see a media item only when a public content or
  taxonomy response embeds it.
- Public responses don't reveal how many items use a media file.

## Non-goals

- Gating the storage addresses themselves (#166 accepted them as public).
- Any change to the admin media routes or to the admin panel. Admin responses
  keep `reference_count`.
- A public media gallery. If one is wanted later, it gets its own design that
  filters by publish state.

## Anti-goals

- Breaking the admin panel's media library, upload or delete flows.
- Leaving a `/api/media` path that silently serves something else, or answers
  in a shape no other API response uses. Once the routes are removed, a request
  there gets a 404 `NOT_FOUND` envelope (decision 3).

## Approaches

- **A. Remove both public media routes (chosen by the maintainer).** It closes
  the gap completely, matches the rule the rest of the public API already
  follows (only published content and taxonomy terms reach readers), and leaves
  nothing new to maintain.
- **B. Keep both routes, filtered to media that a published item or a taxonomy
  term uses.** Rejected: it needs a publish check through every paragraph path
  in the usage counter, and `reference_count` would have to count only
  published items too, for routes nobody calls.
- **C. Make the public routes opt-in through a config flag, gated as in B.**
  Rejected: a config key plus all of B, for a need nobody has raised.

For `reference_count` on public embedded media, the maintainer chose to **drop
it** over counting only published items (the same publish check as B, for a
number readers don't use) or leaving it (the draft hint stays).

## Decisions

1. **Routes.** `GET <prefix>/media` and `GET <prefix>/media/:id` are no longer
   registered. `registerPublicMediaRoutes` and `routes/media.ts` go away.
   `VALID_MEDIA_TYPES`, which the OpenAPI builders and admin document import
   from that file, moves to a module that stays (builder's call where).
2. **Paths.** `PublicPaths` loses `mediaCollection` and `mediaItem`; it keeps
   `openapi`. The admin paths keep their own `mediaCollection` and `mediaItem`.
3. **What `/api/media` answers: an app-wide not-found handler.** Before this
   change `createCmsApp` set no not-found handler, so any path no route matched
   got Hono's built-in plain-text `404 Not Found`, outside the response
   envelope. The app now sets one (maintainer's choice, over keeping the plain
   text): every request no route matches gets 404
   `{ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }`. This
   covers both removed paths, on every API prefix and with versioning on or
   off, and every other unknown path the app receives.
   - Routes registered on the app after `createCmsApp` returns still win, since
     the handler runs only when nothing matches. The Lambda and Vercel entries
     rely on this: they register the admin panel's static route on the app
     afterwards (`adminStaticRoute` in the cli's `server-entries.ts`).
   - The Node server and `manguito dev` send only backend paths to the app
     (`isBackendPath`), so the panel is served outside it there. On Lambda and
     Vercel every request reaches the app, so an unknown path outside the admin
     prefix (such as `/`) now gets the JSON 404 instead of plain text.
   - The versioned catch-all treats `media` as not a version
     (`classifyVersion` returns `not-a-version`), so it falls through to the
     handler. The comments that name `/api/media/:id` as that branch's reason
     are rewritten to name an unversioned route the catch-all also sees, such
     as `/api/taxonomy/<type>`.
4. **Public OpenAPI document.** Its two media entries go. Embedded media in
   public content and taxonomy schemas uses a public media schema without
   `reference_count`, under its own component name, while the admin document
   keeps `MediaItem` with the count. The parity tests that compare the
   documents with real responses must still pass.
5. **Embedded media in public REST reads.** `app.ts` stops passing the usage
   counter to the public repositories' `MediaRead`, so embedded media has no
   `reference_count` and public reads no longer run the count query.
   `app.ts` is the only caller that passes `MediaRead.counter`, so the field
   and the counting branch in the media relation resolver are removed.
6. **Rate limiting.** The list rate limiter no longer covers media, since there
   is no public media list. No config key changes.
7. **Docs and records.**
   - A new ADR in `docs/adr/api/` records that the public API has no media
     routes and that public embedded media carries no reference count, and why.
   - ADR api/0014's "Public content reads that embed media fill it too" and its
     matching consequence are updated to point at the new ADR.
   - ADR api/0002's "Known limitation", `docs/v2/graphql-security.md`'s "Known
     limitation" and `docs/v2/backlog.md` §2 now say the direct-address
     exposure was accepted in #166, and that the public API no longer lists
     media.
   - `packages/api/CONTEXT.md`'s versioned-routes entry says media and the
     OpenAPI document never carry a version segment, and that `PublicPaths`
     exists to make versioning media unexpressible. It is rewritten so that
     `PublicPaths` holds only the OpenAPI document, and media reaches the
     public API only embedded in content and taxonomy responses.
   - Historical phase docs and `docs/errata.md` stay as they are.
8. **Resolver media types (maintainer's choice, over leaving the union).**
   Programmatic resolvers read media fields as core's `MediaValue`, which
   documents itself as the public API's media object and which an api type
   test (`openapi/__tests__/media-value.test.ts`) pins to `mediaItemSchema`.
   The cli's type generator writes media fields as
   `MediaValue | Omit<MediaValue, 'reference_count'>`, because REST used to
   include the count and GraphQL didn't. With the count gone from every public
   read:
   - `MediaValue` drops `reference_count`, and the api type test pins it to the
     public media schema;
   - the generator writes media fields as plain `MediaValue`;
   - `docs/programmatic-fields.md`, the core type-test fixture's comment and the
     generator's comment follow;
   - the sandbox's committed `apps/sandbox/src/manguito-env.d.ts` is updated to
     the new output, so `manguito validate` stays clean there.

   A resolver that reads `.reference_count` gets a type error. At runtime the
   value was already absent over GraphQL, and is now absent everywhere.
9. **Changesets.** `@bobbykim/manguito-cms-api` minor, with an upgrade note: the
   two routes are gone (404 now), public embedded media no longer has
   `reference_count`, and the public OpenAPI document changes to match. A fix
   line says unknown paths now get the JSON `NOT_FOUND` envelope instead of
   plain text. `createCmsApp` options don't change.
   `@bobbykim/manguito-cms-core` minor: `MediaValue` no longer has
   `reference_count`. `@bobbykim/manguito-cms-cli` patch: the generated
   `manguito-env.d.ts` types media fields as `MediaValue`; upgrade note: run
   `manguito types` (or `manguito dev`) to regenerate the committed file, since
   `manguito validate` fails while it is out of date.

## Tests

Each new or changed test names the change that would make it fail, and is seen
failing first.

- `GET /api/media` and `GET /api/media/:id` (a real media id) answer 404
  with the `NOT_FOUND` envelope, with versioning off and with live versions,
  and under a custom `prefix`.
- An unknown path outside the API prefix answers 404 with the `NOT_FOUND`
  envelope, and a route registered on the app after `createCmsApp` returns
  still answers.
- A public content read that embeds media returns the media object without
  `reference_count`, while the admin read of the same media still has it.
- The generator writes media fields as `MediaValue`, a resolver that reads
  `.reference_count` no longer compiles, and `MediaValue` matches the public
  media schema exactly (the api type test).
- The public OpenAPI document has no `/media` paths, and its embedded media
  schema has no `reference_count`; the admin document is unchanged.
- Existing tests that call the public media routes are removed or moved to the
  admin routes when what they test still exists there (for example, the
  `public_url` address tests in `media-public-url.integration.test.ts`).

## Left to the builder

- Where `VALID_MEDIA_TYPES` moves to, and the public media schema's name.
- Which existing tests move to admin routes and which are deleted because the
  behaviour no longer exists.
