# Mount the admin API under `admin.prefix`

**Status:** Draft, awaiting approval.
**Size:** Medium. One idea, the admin API's root, threaded through the api and
the cli. The admin SPA itself doesn't change. Fixes
[#171](https://github.com/bobbykim89/manguito-cms/issues/171).

## Why

`createAdminAdapter({ prefix })` is documented as the way to move the admin
panel ([configuration.md](../../configuration.md)). Only the default `/admin`
works. The SPA calls `${__ADMIN_PREFIX__}/api/...`, but the server always
mounts the admin API at `/admin/api`, and `manguito dev` never tells the SPA the
configured prefix.

### What happens today, measured

On 2026-12-15, a throwaway copy of `apps/sandbox` was run with
`admin: createAdminAdapter({ prefix: '/dashboard' })`,
`api: createAPIAdapter({ prefix: '/content' })`, local storage and a fresh
database.

| | Panel served at | SPA calls | Admin API at | Result |
|---|---|---|---|---|
| `manguito dev` | `/admin` (Vite's `@vite/env` defines `__ADMIN_PREFIX__` as `"/admin"`, from `packages/admin/vite.config.ts`) | `/admin/api` | `/admin/api` | Works at `/admin` only. The printed "Admin panel at …/dashboard" opens a page with no matching route. |
| `manguito start` | `/dashboard` | `/dashboard/api` | `/admin/api` | `POST /dashboard/api/auth/login` returns `200 text/html` (the SPA shell), so nobody can sign in. |

The Lambda and Vercel entries (`adminStaticRoute` in
`packages/cli/src/codegen/server-entries.ts`) serve the panel under the prefix
too, and share the `start` failure.

A custom `api.prefix` was measured too, and it works. On both servers,
`/content/openapi.json` and `/content/blog` answer with JSON, `/api/…` is not
served, and `/graphql` and `/graphql/v1` answer. The one gap: dev also defines
`__API_PREFIX__` as `"/api"`. That is harmless today, because no SPA code reads
it, but this fix closes it too.

## Goals

- A project with `admin.prefix: '/dashboard'` gets its panel at `/dashboard`
  and its admin API at `/dashboard/api`, under `dev`, `start`, Lambda and
  Vercel. Signing in, refreshing and every admin call work.
- `manguito dev` injects both prefixes into the SPA the way `manguito build`
  does, as [ADR admin/0003](../../adr/admin/0003-build-time-prefix-injection.md)
  already requires.
- A project on the default `/admin` sees the same paths as before (see
  "Default projects" below for the traced path).

## Non-goals

- Changing the public API, GraphQL or media routes.
- Renaming the admin API's sub-paths (`/api/auth/login`, `/api/content/...`).
- Serving the panel and the admin API from different prefixes.

## Approaches

- **A. Mount the admin API under `admin.prefix`** (chosen by the maintainer).
  The admin API's root becomes `<admin.prefix>/api`. The SPA already composes
  every call from `__ADMIN_PREFIX__`, so it needs no change. Moving the panel
  moves everything that belongs to it.
- **B. Keep the admin API at `/admin/api`.** The SPA would call it through a
  new injected constant. This is smaller, but a panel at `/dashboard` would
  still talk to `/admin/api`, and that fixed path could collide with a
  configured prefix.
- **C. Stop supporting a custom admin prefix.** Pin `/admin` and deprecate the
  option. This is the cheapest, but it removes a documented feature.

## Design

### The admin API root

- **`normalizeAdminPrefix(prefix: string | undefined): string`** is new in
  `packages/api/src/paths.ts` and exported from the api's root entry. It
  follows `normalizePrefix`: add a leading slash, strip trailing slashes, and
  fall back to `/admin` for `undefined`, `''` or `'/'`.
- **`createAdminPaths(adminPrefix = '/admin')`.** Its root becomes
  `` `${adminPrefix}/api` ``.
- **`createCmsApp({ adminPrefix?: string })`.** The option is normalized with
  `normalizeAdminPrefix` and builds one `AdminPaths` for the whole app.
  Everything that hard-codes `/admin/api` today takes its path from that
  object instead:
  - in `app.ts`: the `app.use('/admin/api/*', …)` registrations for
    `authMiddleware` and `mustChangePasswordCheck`, and the
    `/admin/api/openapi.json` route;
  - in `routes/admin/auth.ts`: the login, refresh and logout routes, and the
    refresh cookie's path, which `setAuthCookie` and `clearAuthCookie` both
    use;
  - in `routes/admin/config.ts` and `routes/admin/schema.ts`: their routes;
  - the `/admin/api/config` stub in `routes/admin/content.ts`;
  - `mustChangePasswordCheck`, whose module-level `changePasswordPath`
    becomes a value the middleware is built with;
  - `buildAdminDocument` and its `ADMIN_EXCLUDED` exclusion, which must keep
    excluding the auth, config, schema and document routes under any prefix.
    AGENTS.md's review guidelines name `ADMIN_EXCLUDED`; keep that export and
    its meaning.

  Routes that already use `createAdminPaths()` (content, taxonomy, media,
  users) get the app's instance.
- **`isBackendPath(url, { apiPrefix, adminPrefix })`.** The admin API becomes
  `` `${adminPrefix}/api` ``, still matched as whole segments. The signature
  changes from #170's `(url, apiPrefix)`. That version is unreleased (master,
  33e1875), so no published caller exists. Update the api changeset
  `.changeset/backend-paths-api.md` to describe the new signature.

### Prefixes that collide

`createCmsApp` refuses, by throwing at setup, a combination where the panel
or its API would overlap another surface:

- the admin prefix equals the API prefix, or either is nested under the
  other;
- the admin prefix is `/graphql` or lies under it.

This is a fatal setup error, which
[ADR 0001](../../adr/0001-throw-vs-result-boundary.md) allows to throw. The
message names both prefixes and says to choose an admin prefix outside them.
Per AGENTS.md, a test must prove that following the message (a
non-overlapping prefix) clears the error. The CLI calls `createCmsApp` at
startup in `dev`, and in the generated entries, so the error surfaces there.

### The CLI

- `dev`:
  - passes `adminPrefix: normalizeAdminPrefix(config.admin.prefix)` to
    `createCmsApp`;
  - passes both prefixes to `isBackendPath`;
  - gives `createViteServer` a `define` of `__ADMIN_PREFIX__` and
    `__API_PREFIX__` with the normalized values, as `build` does. Inline
    config overrides `packages/admin/vite.config.ts`'s defaults.
- `build`:
  - uses the normalized admin prefix for Vite's `base`, the
    `__ADMIN_PREFIX__` define and `generateServerEntries`;
  - the generated `appSetup()` passes `adminPrefix: config.admin.prefix` to
    `createCmsApp`;
  - the Node entry passes both prefixes to `isBackendPath`.
- `dev` and `start` print the panel URL with the normalized prefix.

### Default projects

For a project on the default prefix, the admin API's paths and the refresh
cookie's path stay `/admin/api/...` and `/admin/api/auth`. The path, to be
traced again in the plan:
1. `createAdminAdapter` defaults `prefix` to `'/admin'`.
2. The CLI passes it to `createCmsApp`, which normalizes it to `/admin`.
3. `createAdminPaths('/admin')` builds the root `/admin/api`.

The existing admin route tests, the admin OpenAPI parity test and the smoke
test all run on that default. Each must stay green **without** being edited
to pass.

## Tests

Each test states the mutation it rejects (PLAN-QUALITY §1).

- **api:**
  - `createCmsApp({ adminPrefix: '/dashboard' })` serves `POST
    /dashboard/api/auth/login`, and `POST /admin/api/auth/login` is a 404.
    The refresh cookie's `Path` is `/dashboard/api/auth`.
  - A protected route under `/dashboard/api` still answers 401 without a
    token, so the auth middleware moved with it.
  - A user with `must_change_password` can reach
    `/dashboard/api/users/change-password` and nothing else.
  - The admin OpenAPI document lists `/dashboard/api/...` paths and still
    leaves out the auth, config, schema and document routes.
- **`normalizeAdminPrefix`:** its cases, and the collision check with each
  overlap, plus the suppression test.
- **`isBackendPath`:** the new admin root as whole segments.
  `/dashboard/api/x` is backend, `/dashboard/content` isn't, and the default
  `/admin/api` still is.
- **cli:**
  - dev passes the admin prefix to `createCmsApp` and the defines to Vite. The
    assertions are on what the HTTP handler delivers and on the
    `@vite/env`-equivalent `define`, not on mock calls alone (AGENTS.md P1).
  - The build output's `server.ts` and `appSetup` carry the admin prefix.
- **End to end, once before the PR:** rerun the measurement above. Under
  `dev` and `start`, `/dashboard` serves the panel and `POST
  /dashboard/api/auth/login` returns JSON. Record the result in the PR.

## Docs

- `docs/configuration.md`: `admin.prefix` also moves the admin API.
- A new ADR under `docs/adr/api/` records that the admin API lives at
  `<admin.prefix>/api`. Update [ADR api/0002](../../adr/api/0002-public-admin-split.md),
  which names `/admin/api/*`, to point to it.
- `packages/api/CONTEXT.md` and `packages/admin/CONTEXT.md`, if they name
  `/admin/api` as fixed.
- `createAdminPaths`'s comment in `paths.ts` ("Fixed prefix…").

## Left to the builder

- How `buildAdminDocument` receives the paths (an input field or a parameter),
  and how `ADMIN_EXCLUDED` stays true for any prefix.
- How `mustChangePasswordCheck` is built with its path.
- The exact wording of the collision error, within the rule above.
