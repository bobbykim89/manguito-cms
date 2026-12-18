---
status: accepted
---

# media.reference_count is derived from the media columns when media is read

A media item's `reference_count` is the number of distinct content items and taxonomy terms that hold its id. It is computed whenever media is read, and never stored or adjusted on a write. This supersedes how [ADR 0007](0007-media-reference-count-per-item.md) kept the count, not what it means: it still counts **items**, not reference slots. Design: [derived media reference count](../../superpowers/specs/2026-12-10-derived-media-reference-count-design.md).

**What holds a media id.** An item holds an id when one of its media columns (`image`, `video` or `file` fields, tombstones included) stores it, or when a media column of one of its paragraph rows does, at any nesting depth. A paragraph row reaches its item through `parent_id` and `parent_field` (the parent type's paragraph field), the columns the content reads match on; `parent_type` is not matched, since the reads ignore it and a uuid `id` already names the parent row. A row whose chain ends at an item that no longer exists, or passes through a paragraph field its parent type no longer declares, holds nothing: no API version shows it and no one can edit it. Tombstoned media fields count because older API versions still serve them.

**Where it is computed.** `media-usage.ts` lists every such path from the registry (`mediaReferencePaths`) and builds one query from them (`createMediaReferenceCounter`). The media repository fills `reference_count` on every row it returns, including the response to an alt-text edit, and filters `orphaned=true` on the same condition. Media embedded in public content reads, REST or GraphQL, carries no count and runs no count query ([ADR 0017](0017-no-public-media-routes.md)); before that, public REST reads filled it too.

## Considered Options

- **Keep the stored counter and adjust it on each write (ADR 0007).** Rejected. Each save worked out a change from the fields in its request, so media held in fields the save left alone could be released or added twice (#136). Two overlapping updates both released the old photo, because each read it before the other wrote (#137). A save that failed partway could only apply some of its changes (#134). The Neon HTTP driver cannot hold a lock across the several statements of a save, so the counter could not be kept exact on it.
- **Keep the stored counter and recompute an item's counts after each save.** Rejected for the same Neon reason: overlapping saves of one item could still interleave between the read and the update.
- **Derive the count, and also make media foreign keys `ON DELETE RESTRICT`.** Split out to #140 and done there ([ADR core/0010](../core/0010-media-foreign-keys-restrict.md)). It closes the remaining check-then-delete race at the cost of a migration in every project.

## Consequences

- No write path touches counts. A count is right as soon as the rows are, including after a failed or overlapping save, and counts left wrong by earlier versions correct themselves with no backfill.
- Each media read runs one count query across the tables with media columns. Public content reads run none ([ADR 0017](0017-no-public-media-routes.md)). Media columns are not indexed; at the sizes this CMS targets, sequential scans are acceptable.
- The count query reads every table and column that holds media, so the database must match the schema. If an app starts before `manguito migrate` has created a new type's table or a new media field's column (`manguito start` only warns about pending migrations), every admin media read fails until the migration runs, not only the new type's own routes. The query must not skip a missing table: an under-count would let in-use media be deleted.
- The `reference_count` column first stayed in the generated `media` table, unread and unwritten, so the upgrade needed no destructive migration. Codegen dropped it later (#142): projects upgrading from a version that had it get a `DROP COLUMN` on their next migration, which the migration scanner asks them to confirm.
- The delete check and the delete are separate statements. Media foreign keys are `ON DELETE RESTRICT` ([ADR core/0010](../core/0010-media-foreign-keys-restrict.md)), so a save that adds an image between them makes the database refuse the delete, and the route answers the same 409.
