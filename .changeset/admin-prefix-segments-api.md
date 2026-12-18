---
'@bobbykim/manguito-cms-api': minor
---

Reserve `/uploads`, where uploaded files are served, and add `isAdminPanelPath` to the runtime exports.

- **Breaking:** `createCmsApp` and `findPrefixOverlap` now refuse an admin prefix or an api prefix that is `/uploads`, lies under it, or contains it. Under `manguito dev` and the Node server `manguito build` generates, such a prefix hid either the admin panel or every uploaded file behind the other (#182). The refusal applies on every target, including Lambda and Vercel, where nothing serves `/uploads`, so a project there that used such a prefix must move it, such as to `/admin` or `/api`. `manguito build` reports it before deploying; an app that calls `createCmsApp` directly throws at startup.
- `isAdminPanelPath(url, adminPrefix)` (from `@bobbykim/manguito-cms-api/runtime`) is true for the admin prefix and paths under it as whole segments.
