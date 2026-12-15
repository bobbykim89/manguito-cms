---
'@bobbykim/manguito-cms-cli': patch
---

Without a terminal, `manguito migrate` and `manguito migrate --dry-run` exit 1 with `MIGRATION_NEEDS_TERMINAL` and how to fix it, instead of reporting success with no migration, when drizzle-kit needs to ask whether a column or table was renamed. `manguito dev` exits 1 at startup with `PUSH_NEEDS_TERMINAL` in the same case; a schema reload reports it and keeps serving the last good schema.
