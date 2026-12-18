---
'@bobbykim/manguito-cms-cli': minor
---

- The Node server `manguito build` generates serves the admin panel only for the admin prefix's own path segments. `/administrator` next to the default `/admin` prefix used to get the panel's page and now gets a 404 (#181). Rebuild to pick this up.
- `manguito build`, `dev` and `validate` stop with a guided error when `admin.prefix` or `api.prefix` overlaps `/uploads` (#182). Such a config used to build, then hide the admin panel or the uploaded files.
