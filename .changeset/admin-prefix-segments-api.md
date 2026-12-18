---
'@bobbykim/manguito-cms-api': minor
---

Reserve `/uploads`, where uploaded files are served, and add `isAdminPanelPath` to the runtime exports.

- `createCmsApp` and `findPrefixOverlap` now refuse an admin prefix or an api prefix that is `/uploads`, lies under it, or contains it. Such a prefix hid either the admin panel or every uploaded file behind the other (#182). Move the prefix elsewhere, such as `/admin` or `/api`.
- `isAdminPanelPath(url, adminPrefix)` (from `@bobbykim/manguito-cms-api/runtime`) is true for the admin prefix and paths under it as whole segments.
