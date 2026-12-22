---
'@bobbykim/manguito-cms-core': minor
---

`defineConfig` accepts `programmatic.cache.max_entries`, the most entries the programmatic field cache keeps across every field (default 10,000; `0` turns caching off). A value that isn't a whole number of 0 or more is refused with an error naming the setting. `resolveProgrammaticCache`, `DEFAULT_PROGRAMMATIC_CACHE_MAX_ENTRIES` and the `ProgrammaticCacheConfig` / `ResolvedProgrammaticCacheConfig` types are exported.
