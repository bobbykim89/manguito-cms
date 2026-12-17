# Remove the public media routes

**Status:** Draft, awaiting approval.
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
- Leaving a `/api/media` path that silently serves something else. Once the
  routes are removed, a request there gets the usual 404 `NOT_FOUND` envelope.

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
3. **What `/api/media` answers.** The app's not-found handling answers both
   paths with 404 `NOT_FOUND` in the standard envelope, on every API prefix and
   with versioning on or off. The versioned catch-all already treats `media` as
   not a version (`classifyVersion` returns `not-a-version`), so it falls
   through; the comment that names `/api/media/:id` as the reason is updated to
   say why the branch still matters, or the builder shows it no longer does.
4. **Public OpenAPI document.** Its two media entries go. Embedded media in
   public content and taxonomy schemas uses a public media schema without
   `reference_count`, under its own component name, while the admin document
   keeps `MediaItem` with the count. The parity tests that compare the
   documents with real responses must still pass.
5. **Embedded media in public REST reads.** `app.ts` stops passing the usage
   counter to the public repositories' `MediaRead`, so embedded media has no
   `reference_count` and public reads no longer run the count query.
   `MediaRead.counter` stays optional for any other caller; if no caller is left
   passing it, the builder may remove it.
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
8. **Changeset.** `@bobbykim/manguito-cms-api` minor, with an upgrade note: the
   two routes are gone (404 now), public embedded media no longer has
   `reference_count`, and the public OpenAPI document changes to match.
   `createCmsApp` options don't change.

## Tests

Each new or changed test names the change that would make it fail, and is seen
failing first.

- `GET /api/media` and `GET /api/media/:id` (a real media id) answer 404
  `NOT_FOUND`, with versioning off and with live versions, and under a custom
  `prefix`.
- A public content read that embeds media returns the media object without
  `reference_count`, while the admin read of the same media still has it.
- The public OpenAPI document has no `/media` paths, and its embedded media
  schema has no `reference_count`; the admin document is unchanged.
- Existing tests that call the public media routes are removed or moved to the
  admin routes when what they test still exists there (for example, the
  `public_url` address tests in `media-public-url.integration.test.ts`).

## Left to the builder

- Where `VALID_MEDIA_TYPES` moves to, and the public media schema's name.
- Whether `MediaRead.counter` and the public `createMediaReferenceCounter` call
  in `app.ts` can be removed outright.
- Which existing tests move to admin routes and which are deleted because the
  behaviour no longer exists.
