---
'@bobbykim/manguito-cms-api': minor
---

The public API no longer lists or serves media on its own. `GET <prefix>/media` and `GET <prefix>/media/:id` are removed: they returned every media item with its address, including files only drafts use and uploads never attached to anything. Media still reaches readers embedded in content and taxonomy responses, and the admin media routes don't change.

Media embedded in public REST responses no longer has `reference_count`. The count included drafts, so a published item could reveal that unpublished items use the same file. Public reads also run one query fewer. The admin media routes keep the count.

Requests that no route matches now get 404 `{ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }` instead of Hono's plain-text `404 Not Found`.

**Upgrade notes:**

- `GET <prefix>/media` and `GET <prefix>/media/:id` now answer 404 `NOT_FOUND`. Read media from the content and taxonomy responses that embed it, or from the admin media routes.
- Don't rely on `reference_count` in public responses; it is gone.
- The public OpenAPI document no longer has the media paths, and names embedded media `PublicMedia` instead of `MediaItem`. The admin document is unchanged.
