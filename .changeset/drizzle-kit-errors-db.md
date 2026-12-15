---
'@bobbykim/manguito-cms-db': patch
---

`generateMigration`, `previewMigration` and `runDevMigration` now throw `DRIZZLE_KIT_FAILED` when drizzle-kit prints an error and exits 0, as it does for a schema file that doesn't compile or throws while loading, or for a push statement the database rejects. Before, they returned as if nothing had changed. The check works with or without a terminal: drizzle-kit's stderr is now always piped and forwarded, while stdin and stdout stay inherited in a terminal so its questions still work. The `DRIZZLE_KIT_FAILED` code is exported.
