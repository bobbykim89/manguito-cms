---
'@bobbykim/manguito-cms-api': minor
---

Export `isBackendPath(url, { apiPrefix, adminPrefix })` from `@bobbykim/manguito-cms-api/runtime`: whether a request belongs to the API (the public prefix, the admin API at `<adminPrefix>/api`, or GraphQL) rather than the admin panel. Prefixes match only whole path segments, so a prefix of `/a` no longer claims `/admin`.
