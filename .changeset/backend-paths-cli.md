---
'@bobbykim/manguito-cms-cli': patch
---

GraphQL now works under `manguito start`: the server `manguito build` generates used to send `/graphql` and `/graphql/<version>` to the admin panel, which answered 404. Under `manguito dev`, versioned endpoints such as `/graphql/v1` reach the API instead of the admin panel. Both servers also match `api.prefix` only as whole path segments, so a prefix such as `/a` no longer sends admin pages to the API. Rebuild with `manguito build` to pick up the fix.
