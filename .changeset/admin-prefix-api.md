---
'@bobbykim/manguito-cms-api': minor
---

`createCmsApp` takes `adminPrefix` (`admin.prefix`) and mounts the admin API under it, at `<adminPrefix>/api` (`/admin/api` by default). The auth routes, the refresh cookie's path, the password-change exemption and the admin OpenAPI document move with it. `normalizeAdminPrefix` and `findPrefixOverlap` are exported.

**Breaking for some configs:** an admin prefix that overlaps `prefix` or `/graphql` is now refused at startup, in either direction. This includes an `api.prefix` nested under the admin prefix, such as `/admin/v1` next to the default `/admin`, which used to work. Move one of the two prefixes so neither contains the other.
