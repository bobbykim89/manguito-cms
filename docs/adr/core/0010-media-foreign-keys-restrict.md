---
status: accepted
---

# Media foreign keys are ON DELETE RESTRICT

Every media column (`image`, `video` and `file` fields, in content types, taxonomy types and paragraph types) has a foreign key to `media(id)` with `ON DELETE RESTRICT`, whether the field is required or not. `buildMediaField` in `packages/core/src/registry/fieldTypeRegistry.ts` sets it, and db codegen emits it.

The database therefore refuses to delete media that any row still holds. `DELETE /admin/api/media/:id` checks first, through the derived reference count ([ADR api/0014](../api/0014-media-reference-count-derived.md)), and answers 409 `MEDIA_IN_USE`. The delete itself then runs as one transaction (`deleteMediaStatements` in `packages/api/src/media-usage.ts`):
1. It locks the media row, so a save adding the media waits.
2. It releases the media from rows no item reaches.
3. It deletes the media only if no item holds it.

The route answers the same 409 when the delete is refused, whether by that last condition or by a foreign key (#140).

**Rows no item reaches.** The count treats some paragraph rows as holding nothing: rows whose item is gone, rows under a paragraph field their parent type no longer declares, and rows of a paragraph type that no field embeds any more. With `RESTRICT` those rows would still refuse the delete of media the Orphaned tab lists, and nothing in the admin could clear them. So the delete releases the media from them, as `SET NULL` used to: a nullable column is cleared, and a row whose required media column holds it is deleted, since no item shows it. The release covers the media columns of every registered paragraph type, not only those an item can reach, because a type no field embeds still has its table and foreign keys. It runs only when no item holds the media, so every row it touches is one no item reaches.

## Why

The check and the delete are separate statements. With `SET NULL`, a save that added an image between them lost it: the delete went through and cleared the item's column. A required media field (`NOT NULL`) turned the same race into a 500 from the not-null violation.

## Considered Options

- **Keep `SET NULL` and rely on the API's check.** Rejected: the race above stays open, and nothing stops a delete issued outside the API.
- **`RESTRICT` for required media fields only, as references do ([ADR 0008](0008-one-rule-for-relation-cardinality.md)).** Rejected. An optional reference that loses its target is cleared, and the item still makes sense. A cleared media column makes an image disappear from published content without anyone deciding it should. The admin already refuses those deletes for optional fields; the constraint makes the database agree.

## Consequences

- Every project gets a migration on its first `manguito migrate` after upgrading: drizzle-kit drops and re-creates each media foreign key. It isn't destructive, so the migration scanner doesn't ask to confirm.
- Media held only by a column outside the registry, such as one left behind by a declined `DROP COLUMN`, can't be deleted until that column is cleared: the foreign key refuses it, and the route answers 409.
- The media delete route deletes the row **before** the file in storage. If the database refuses the delete, the file is still there for the item that shows it. If storage then fails to remove the file, the delete still succeeds, since the media has left the library, and the leftover file is logged.
- Removing media directly in SQL now fails while any row holds it. Clear the column first.
