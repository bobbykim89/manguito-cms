---
'@bobbykim/manguito-cms-api': patch
'@bobbykim/manguito-cms-core': minor
'@bobbykim/manguito-cms-db': patch
---

Media reference counts are now worked out from the content that holds each media file whenever media is read, instead of being stored and adjusted on every save. They no longer go wrong when a save leaves some fields untouched, overlaps another save of the same item, or fails partway, so an image an item still shows can no longer read as unused and be deleted. Counts left wrong by earlier versions correct themselves. Media embedded in public content responses carry the same count. The `reference_count` column stays in the database but is no longer read or written. `MediaRepository` no longer has `incrementReferenceCount` or `decrementReferenceCount`.

Run `manguito migrate` before starting a version whose schema adds a type or a media field: the count reads every table and column that holds media, so until the migration runs, media reads and public reads that embed media fail.
