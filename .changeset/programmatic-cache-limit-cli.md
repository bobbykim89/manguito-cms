---
'@bobbykim/manguito-cms-cli': patch
---

`manguito dev` and the servers `manguito build` generates pass `programmatic.cache` to the app, so `programmatic.cache.max_entries` in `manguito.config.ts` bounds the programmatic field cache. Rebuild to pick this up. An invalid value stops `build`, `dev` and `validate` when the config loads.
