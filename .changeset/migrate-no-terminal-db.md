---
'@bobbykim/manguito-cms-db': patch
---

Without a terminal, `generateMigration` and `previewMigration` throw `MIGRATION_NEEDS_TERMINAL` when drizzle-kit needs to ask whether a column or table was renamed, instead of returning as if no migration were needed. drizzle-kit can't ask without a terminal, and exits 0 having written nothing. The `MIGRATION_NEEDS_TERMINAL` and `PUSH_NEEDS_TERMINAL` codes are exported.

`runDevMigration` (`drizzle-kit push`) throws `PUSH_NEEDS_TERMINAL`, leaving the database unchanged, when push needs to ask a question without a terminal: whether a column or table was renamed, or whether to drop data.
