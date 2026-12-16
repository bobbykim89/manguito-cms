---
'@bobbykim/manguito-cms-cli': patch
---

A custom `admin.prefix` now works. The admin panel's API calls used to go to `<prefix>/api` while the server only served `/admin/api`, so signing in failed under `manguito start`, Lambda and Vercel, and `manguito dev` ignored the prefix and served the panel at `/admin`. Now the panel and its API both follow `admin.prefix` everywhere. Rebuild with `manguito build` to pick up the fix.
