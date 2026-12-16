---
'@bobbykim/manguito-cms-cli': patch
---

A custom `admin.prefix` now works. The admin panel's API calls used to go to `<prefix>/api` while the server only served `/admin/api`, so signing in failed under `manguito start`, Lambda and Vercel, and `manguito dev` ignored the prefix and served the panel at `/admin`. Now the panel and its API both follow `admin.prefix` everywhere. Rebuild with `manguito build` to pick up the fix. On Vercel, also update the `vercel.json` rewrites and the static staging directory to the new prefix (docs/deployment/vercel.md).

Every command now checks the config's prefixes when it loads it: an `admin.prefix` that overlaps `api.prefix` or `/graphql`, including an `api.prefix` nested under the admin prefix that used to be accepted, stops `manguito build`, `validate` and `dev` with a guided error before anything is deployed or written to the database.
