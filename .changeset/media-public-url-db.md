---
'@bobbykim/manguito-cms-db': minor
---

The generated `media` table has a new nullable `storage_key` column, which holds the storage key the API builds each media address from.

**Upgrade note:** run `manguito migrate` after upgrading. The migration adds the column and asks nothing. Until it runs, media uploads and deletes fail because the column doesn't exist; a failed delete removes nothing.
