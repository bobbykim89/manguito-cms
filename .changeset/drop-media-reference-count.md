---
'@bobbykim/manguito-cms-db': minor
---

**Breaking:** the generated `media` table no longer has a `reference_count` column. The API has derived each media item's reference count from the media columns since the count stopped being stored, so nothing read or wrote the column, and its value had gone stale. After upgrading, run `manguito migrate`: the migration drops the column, and the migration check asks you to confirm the `DROP COLUMN media.reference_count`. `manguito dev` asks once too: on a database that already has media, `drizzle-kit push` asks before dropping a column that holds data. Queries or tools of your own that read the column directly need the API's `reference_count` field instead. Rolling the API back to a version that read the stored column now fails loudly instead of treating in-use media as unused.
