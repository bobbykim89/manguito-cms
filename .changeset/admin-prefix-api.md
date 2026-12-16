---
'@bobbykim/manguito-cms-api': minor
---

`createCmsApp` takes `adminPrefix` (`admin.prefix`) and mounts the admin API under it, at `<adminPrefix>/api` (`/admin/api` by default). The auth routes, the refresh cookie's path, the password-change exemption and the admin OpenAPI document move with it. `normalizeAdminPrefix` is exported. An admin prefix that overlaps `prefix` or `/graphql` is refused at startup.
