---
'@bobbykim/manguito-cms-db': patch
---

Without a terminal, `generateMigration` and `previewMigration` throw `MIGRATION_NEEDS_TERMINAL` when drizzle-kit needs to ask whether a column or table was renamed, instead of returning as if no migration were needed. drizzle-kit can't ask without a terminal, and exits 0 having written nothing. The `MIGRATION_NEEDS_TERMINAL` and `PUSH_NEEDS_TERMINAL` codes are exported.

`runDevMigration` (`drizzle-kit push`) throws `PUSH_NEEDS_TERMINAL` in the same case, leaving the database unchanged.
