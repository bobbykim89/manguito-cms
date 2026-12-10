---
status: accepted
---

# Media foreign keys are ON DELETE RESTRICT

Every media column (`image`, `video` and `file` fields, in content types, taxonomy types and paragraph types) has a foreign key to `media(id)` with `ON DELETE RESTRICT`, whether the field is required or not. `buildMediaField` in `packages/core/src/registry/fieldTypeRegistry.ts` sets it, and db codegen emits it.

The database therefore refuses to delete media that any row still holds. `DELETE /admin/api/media/:id` checks first, through the derived reference count ([ADR api/0014](../api/0014-media-reference-count-derived.md)), and answers 409 `MEDIA_IN_USE`. The constraint covers a use that a save adds after that check. The route maps the foreign-key violation to the same 409 (#140).

## Why

The check and the delete are separate statements. With `SET NULL`, a save that added an image between them lost it: the delete went through and cleared the item's column. A required media field (`NOT NULL`) turned the same race into a 500 from the not-null violation.

## Considered Options

- **Keep `SET NULL` and rely on the API's check.** Rejected: the race above stays open, and nothing stops a delete issued outside the API.
- **`RESTRICT` for required media fields only, as references do ([ADR 0008](0008-one-rule-for-relation-cardinality.md)).** Rejected. An optional reference that loses its target is cleared, and the item still makes sense. A cleared media column makes an image disappear from published content without anyone deciding it should. The admin already refuses those deletes for optional fields; the constraint makes the database agree.

## Consequences

- Every project gets a migration on its first `manguito migrate` after upgrading: drizzle-kit drops and re-creates each media foreign key. It isn't destructive, so the migration scanner doesn't ask to confirm.
- The media delete route deletes the row **before** the file in storage. If the database refuses the delete, the file is still there for the item that shows it. If storage then fails to remove the file, the delete still succeeds, since the media has left the library, and the leftover file is logged.
- Removing media directly in SQL now fails while any row holds it. Clear the column first.
