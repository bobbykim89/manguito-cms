---
status: accepted
---

# The public API has no media routes, and public media carries no reference count

The public API serves media only embedded in content and taxonomy responses. `GET <prefix>/media` and `GET <prefix>/media/:id` were removed, and media embedded in public REST reads no longer has `reference_count`. Programmatic resolvers read media through core's `MediaValue`, which matches the public media object and so has no count either. Requests no route matches get 404 `{ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }`, so the removed paths answer in the standard envelope. Design: [remove the public media routes](../../superpowers/specs/2026-12-17-remove-public-media-routes-design.md).

**Context.** #166 accepted that media files stay publicly reachable by their address: writers paste direct file links into content, and those links have to keep working. Files that only drafts use were safe in practice because their storage keys are random UUIDs that nobody can guess. The public media list undid that: it returned every media row with its address, including draft-only files and uploads never attached to anything, and `GET <prefix>/media/:id` returned any media item by id. Media embedded in a public read also carried `reference_count`, which counts drafts, so a published post could reveal that unpublished items use the same file.

Nothing needed those routes. The admin panel's media library uses the admin media routes (`<adminPrefix>/api/media`, gated by `media:read`). Public content and taxonomy reads already embed the full media object for each media field. GraphQL has no media query, and its `Media` type never had a count.

## Considered Options

- **Remove both public media routes.** Chosen. It closes the gap, follows the rule the rest of the public API already follows (only published content and taxonomy terms reach readers), and leaves nothing to maintain.
- **Keep the routes, filtered to media a published item or a taxonomy term uses.** Rejected. The usage counter would need a publish check through every paragraph path, and `reference_count` would have to count only published items too, for routes nobody calls.
- **Make the public routes opt-in through a config flag, gated as above.** Rejected. A config key plus all of the filtering, for a need nobody has raised.
- **For `reference_count` on public embedded media: count only published items, or leave it.** Rejected. Counting only published items needs the same publish check for a number readers don't use. Leaving it keeps the hint that hidden items exist.
- **For the removed paths: keep Hono's plain-text 404.** Rejected. Every other API response uses the envelope, and a client calling a removed route should get a body it can read.

## Consequences

- Callers of `GET <prefix>/media` or `GET <prefix>/media/:id` get 404 `NOT_FOUND`. A public media gallery, if one is wanted later, needs its own design that filters by publish state.
- The admin media routes and their `reference_count` are unchanged. The public OpenAPI document names embedded media `PublicMedia`; the admin document keeps `MediaItem`.
- Public reads that embed media no longer run the usage count query.
- A programmatic resolver that read `.reference_count` gets a type error. The value was never present over GraphQL, and is now absent everywhere. Projects regenerate their committed `manguito-env.d.ts` with `manguito types` or `manguito dev`.
- Every request the app receives that no route matches now gets the JSON 404, including, on Lambda and Vercel, paths outside the API and the admin prefix. Routes registered on the app after `createCmsApp` returns, such as the Lambda and Vercel admin static route, still answer.
- Media addresses themselves stay public, as #166 accepted. Storage keys remain the only thing keeping a draft-only file from being found.
