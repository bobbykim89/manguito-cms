---
'@bobbykim/manguito-cms-db': minor
'@bobbykim/manguito-cms-api': patch
---

`created_at` and `updated_at` are now stamped in UTC whatever the database's time zone. The API's writes, the generated column defaults and the seeder use `timezone('utc', now())` instead of `now()`, which stamped the database session's local time into these `timestamp` columns, so a database set to a local zone stored its wall clock while the admin read the text as UTC. A UTC database time zone is no longer required. The generated defaults change on every table, so run `manguito migrate` after upgrading; the migration only sets new column defaults. Rows written before the upgrade are not converted.
