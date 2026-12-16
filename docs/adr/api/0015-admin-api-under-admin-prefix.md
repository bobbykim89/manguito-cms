---
status: accepted
---

# The admin API is mounted under admin.prefix

The admin API lives at `<admin.prefix>/api`, `/admin/api` by default. `createCmsApp({ adminPrefix })` normalizes the prefix (`normalizeAdminPrefix`) and builds one `AdminPaths` from it, and every admin route, the auth middleware, the refresh cookie's path, the password-change exemption and the admin OpenAPI document take their paths from that object. The CLI passes `admin.prefix` to `createCmsApp`, to `isBackendPath` and, in both `manguito dev` and `manguito build`, to the admin SPA's `__ADMIN_PREFIX__` ([admin 0003](../admin/0003-build-time-prefix-injection.md)). The SPA already composed every call as `${__ADMIN_PREFIX__}/api/...`, so it did not change. Design: [admin API under admin.prefix](../../superpowers/specs/2026-12-15-admin-api-under-admin-prefix-design.md). Fixes [#171](https://github.com/bobbykim89/manguito-cms/issues/171).

`createCmsApp` refuses, at setup, an admin prefix that equals the API prefix, is nested in it or contains it, or is `/graphql` or under it: the panel and its API would otherwise share paths with another surface.

## Considered Options

- **Keep the admin API at a fixed `/admin/api`**, with the SPA calling it through a new injected constant — rejected: smaller, but a panel moved to `/dashboard` would still talk to `/admin/api`, and that fixed path could collide with a configured prefix.
- **Stop supporting a custom admin prefix** — rejected: the cheapest change, but it removes a documented option.

## Consequences

- Changing `admin.prefix` moves the panel, its API and the refresh cookie together. Signed-in users sign in again, since the old cookie's path no longer matches.
- Projects on the default prefix see the same paths as before.
