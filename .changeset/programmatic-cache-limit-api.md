---
'@bobbykim/manguito-cms-api': minor
---

The programmatic field cache keeps at most `programmatic.cache.max_entries` entries across every field (default 10,000), dropping the least recently used first. Before, nothing removed an entry, so a long-running server grew by one entry per item read, per cached field. `max_entries: 0` turns caching off, and a field whose `ttl` is 0, negative or not a number is no longer stored at all. `createCmsApp` takes `programmatic: { cache: { max_entries } }` and refuses a value that isn't a whole number of 0 or more at startup.
