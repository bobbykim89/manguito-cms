# Admin API under admin.prefix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A custom `admin.prefix` moves both the admin panel and its API (`<admin.prefix>/api`) under `dev`, `start`, Lambda and Vercel, fixing #171.

**Architecture:** `createCmsApp` takes a normalized `adminPrefix` and builds one `AdminPaths` from it. Every registrar, middleware and the admin OpenAPI document take their paths from that object instead of hard-coding `/admin/api`. `isBackendPath` learns the admin root. The CLI passes the admin prefix to `createCmsApp`, to `isBackendPath`, and (in dev, as build already does) to Vite's `define`.

**Tech Stack:** TypeScript, Hono, Vitest, Vite, tsup.

**Spec:** [docs/superpowers/specs/2026-12-15-admin-api-under-admin-prefix-design.md](../specs/2026-12-15-admin-api-under-admin-prefix-design.md)

## Global Constraints

- The admin API root is `` `${adminPrefix}/api` ``. The default admin prefix is `/admin`, so the default root stays `/admin/api`.
- The refresh cookie's path is `` `${adminPrefix}/api/auth` ``.
- `normalizeAdminPrefix(undefined | '' | '/')` returns `/admin`. Otherwise it adds a leading slash and strips trailing slashes, like `normalizePrefix`.
- `createCmsApp` throws at setup when the admin prefix equals the API prefix, either is nested under the other (whole segments), or the admin prefix is `/graphql` or under it. The message names both prefixes and says to choose an admin prefix outside them.
- `isBackendPath(url, { apiPrefix, adminPrefix })` replaces `isBackendPath(url, apiPrefix)`. #170's form is unreleased.
- Existing tests that run on the default prefix must pass **without edits**, except tests that call `isBackendPath` or pin its call string (`packages/api/src/runtime/__tests__/backend-paths.test.ts`, `packages/cli/tests/server-entries.test.ts`, `packages/cli/tests/build.test.ts`), whose signature changes.
- Keep `ADMIN_EXCLUDED` exported from `packages/api/src/openapi/admin-document.ts` with its current value. AGENTS.md's review guidelines and `document-parity.integration.test.ts` use it.
- Every test names the mutation it rejects in a `// MUTATION:` comment. Watch each fail before implementing.
- Gates before the PR: `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`.
- Conventional commits with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A registrar left on the default `createAdminPaths()`.** A route stays at `/admin/api/...` while the rest move. Task 2's route-table test lists every admin route under `/dashboard/api` and none under `/admin/api`.
2. **dev's schema-reload `createCmsApp` call** (the second call in `packages/cli/src/commands/dev.ts`, in `onSchemaFileChange`) not passing `adminPrefix`. After the first schema edit, the admin API silently moves back to `/admin/api`. Task 4 tests the reload path.
3. **A trailing slash or missing leading slash in `admin.prefix`** (`'dashboard/'`). Vite's `base`, the define and the server disagree. Task 1 covers normalization; Task 4 asserts the CLI passes the normalized value.
4. **A must-change-password user under a custom prefix.** If the exemption keeps `/admin/api/users/change-password`, they are locked out. Task 2 covers it.
5. **The admin OpenAPI document under a custom prefix.** `buildAdminDocument` lists paths from its module-level `createAdminPaths()`, so a custom-prefix app would document `/admin/api` routes and match no gates. Task 3 covers it.

---

### Task 1: Prefix helpers and `isBackendPath`

**Files:**

- Modify: `packages/api/src/paths.ts`
- Modify: `packages/api/src/index.ts` (export `normalizeAdminPrefix`)
- Modify: `packages/api/src/runtime/backend-paths.ts`
- Test: `packages/api/src/__tests__/paths.test.ts`, `packages/api/src/runtime/__tests__/backend-paths.test.ts`

**Interfaces:**

- Produces:
  - `normalizeAdminPrefix(prefix: string | undefined): string`, exported from `paths.ts` and from the api's root `index.ts`;
  - `createAdminPaths(adminPrefix?: string): AdminPaths`, root `` `${adminPrefix ?? '/admin'}/api` ``;
  - `assertPrefixesDoNotOverlap(apiPrefix: string, adminPrefix: string): void` in `paths.ts`. It throws `Error` and takes normalized inputs;
  - `isBackendPath(url: string, prefixes: { apiPrefix: string; adminPrefix: string }): boolean`.

- [ ] **Step 1: Write the failing tests** in `paths.test.ts`:
  - `normalizeAdminPrefix`: `undefined`, `''` and `'/'` each give `'/admin'`; `'dashboard'` gives `'/dashboard'`; `'/dashboard//'` gives `'/dashboard'`. MUTATION: reuse `normalizePrefix`, which falls back to `/api`.
  - `createAdminPaths('/dashboard').contentIndex()` is `'/dashboard/api/content'`, and `createAdminPaths().changePassword()` is `'/admin/api/users/change-password'`. MUTATION: ignore the argument.
  - `assertPrefixesDoNotOverlap` throws for each of these `(api, admin)` pairs:
    - `('/api', '/api')`;
    - `('/api', '/api/admin')`;
    - `('/cms/api', '/cms')`;
    - `('/api', '/graphql')`;
    - `('/api', '/graphql/admin')`.

    Each message contains both prefixes. MUTATION: check equality only.
  - Suppression (AGENTS.md: a suggested fix must clear the error): `('/api', '/dashboard')`, `('/api', '/apiary')` and `('/api', '/admin')` don't throw. MUTATION: a bare `startsWith`, which rejects `/apiary`.
- [ ] **Step 2: Rewrite `backend-paths.test.ts` calls** to the object form. Add these cases:
  - `isBackendPath('/dashboard/api/x', { apiPrefix: '/api', adminPrefix: '/dashboard' })` is true;
  - `/dashboard/content` with the same prefixes is false;
  - `/admin/api/config` with `adminPrefix: '/admin'` is true;
  - `/admin/api/config` with `adminPrefix: '/dashboard'` is false (MUTATION: keep the fixed `/admin/api`);
  - `/dashboard/apikeys` is false (MUTATION: drop the segment boundary).
- [ ] **Step 3: Run and watch them fail.**
  Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/paths.test.ts src/runtime/__tests__/backend-paths.test.ts`
  Expected: FAIL. `normalizeAdminPrefix` and `assertPrefixesDoNotOverlap` are not exported, and the new `isBackendPath` cases fail.
- [ ] **Step 4: Implement.** Reuse `backend-paths.ts`'s whole-segment test for the overlap check by moving `isUnder` to `paths.ts` and importing it, so that both share one definition. The error message: `` `admin.prefix "${adminPrefix}" overlaps api.prefix "${apiPrefix}" or "/graphql". Choose an admin prefix outside both, such as "/admin".` `` Skip the "such as" example when `apiPrefix` is itself `/admin` or under it. Update the comment above `createAdminPaths` (it says "Fixed prefix").
- [ ] **Step 5: Run the tests and see them pass.** Same command. Expected: PASS.
- [ ] **Step 6: Commit** `feat(api): normalize the admin prefix and route its API by it`.

### Task 2: `createCmsApp({ adminPrefix })`

**Files:**

- Modify: `packages/api/src/app.ts`
- Modify:
  - `packages/api/src/routes/admin/auth.ts`, `config.ts`, `schema.ts`, `content.ts`, `media.ts`, `users.ts`;
  - `packages/api/src/middleware/must-change-password.ts`.
- Test: `packages/api/src/__tests__/app.test.ts`
- Create: `packages/api/src/__tests__/admin-prefix.integration.test.ts`

**Interfaces:**

- Consumes: Task 1's `normalizeAdminPrefix`, `createAdminPaths`, `assertPrefixesDoNotOverlap`.
- Produces:
  - `CreateCmsAppOptions.adminPrefix?: string`;
  - each registrar takes the app's paths as a final parameter, `paths: AdminPaths = createAdminPaths()`: `registerAuthRoutes`, `registerConfigRoute`, `registerSchemaRoute`, `registerUserRoutes`, `registerAdminMediaRoutes` and `registerAdminContentRoutes`;
  - `createMustChangePasswordCheck(changePasswordPath: string): MiddlewareHandler` replaces the `mustChangePasswordCheck` constant. Keep the `mustChangePasswordCheck` export as `createMustChangePasswordCheck(createAdminPaths().changePassword())`: `packages/api/src/middleware/__tests__/must-change-password.test.ts` imports it and must pass unedited.

- [ ] **Step 1: Write the failing unit tests** in `app.test.ts`, using its `mockStorage`, `mockRegistry` and `mockDb`:
  - `createCmsApp({ ..., adminPrefix: '/dashboard' })`. Every route in `app.routes` whose path starts with `/dashboard` or `/admin` starts with `/dashboard/api` or is a `use` middleware under it.
  - That list includes `POST /dashboard/api/auth/login`, `GET /dashboard/api/config`, `GET /dashboard/api/schema`, `GET /dashboard/api/users`, `GET /dashboard/api/media`, `GET /dashboard/api/content` and `GET /dashboard/api/openapi.json`. These are one per registrar plus the document.
  - No route path starts with `/admin/`.

  MUTATION: leave any one registrar on its default paths, or leave the `/admin/api/*` `use()` lines.
  - `adminPrefix: 'dashboard/'` registers `/dashboard/api/config`. MUTATION: skip `normalizeAdminPrefix`.
  - `createCmsApp({ ..., prefix: '/api', adminPrefix: '/api' })` throws `/overlaps api\.prefix/`, and `adminPrefix: '/dashboard'` with the same `prefix` doesn't. MUTATION: never call `assertPrefixesDoNotOverlap`.
- [ ] **Step 2: Write the failing integration test** `admin-prefix.integration.test.ts`. Copy the roles and users setup from `auth.integration.test.ts` (its `SYSTEM_ROLES`, `TEST_REGISTRY` and `beforeAll` table setup), with its own ids and emails. Build the app with `createCmsApp({ storage: createLocalAdapter(), registry, db, adminPrefix: '/dashboard' })`. Cases:
  - `POST /dashboard/api/auth/login` with correct credentials gives 200, `ok: true`, and a `refresh_token` cookie whose `Path=/dashboard/api/auth`. MUTATION: leave the cookie path `/admin/api/auth`.
  - `POST /admin/api/auth/login` gives 404. MUTATION: register auth routes on both roots.
  - `GET /dashboard/api/users` with no cookie gives 401 `UNAUTHORIZED`. MUTATION: leave `authMiddleware` on `/admin/api/*`.
  - A user with `must_change_password = true`, signed in:
    - `GET /dashboard/api/users` gives 403 `PASSWORD_CHANGE_REQUIRED`;
    - `POST /dashboard/api/users/change-password` doesn't give 403 `PASSWORD_CHANGE_REQUIRED`. Assert the code, not a specific success status.

    MUTATION: keep the exemption at `/admin/api/users/change-password`.
  - `POST /dashboard/api/auth/logout` clears the refresh cookie at `Path=/dashboard/api/auth`. MUTATION: leave `clearAuthCookie`'s path.
- [ ] **Step 3: Run and watch them fail.**
  Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/__tests__/app.test.ts src/__tests__/admin-prefix.integration.test.ts`
  Expected: FAIL. `adminPrefix` is ignored, so routes sit under `/admin/api`.
- [ ] **Step 4: Implement.**
  - In `createCmsApp`, compute `const adminPrefix = normalizeAdminPrefix(options.adminPrefix)`, call `assertPrefixesDoNotOverlap(prefix, adminPrefix)` and build `const adminPaths = createAdminPaths(adminPrefix)`.
  - Replace the two `app.use('/admin/api/*', …)` calls and `app.get('/admin/api/openapi.json', …)` with paths built from `adminPaths`. If `AdminPaths` needs them, add `root(): string` and `openapi(): string` members.
  - Pass `adminPaths` to every registrar.
  - In the registrars, replace the hard-coded `'/admin/api/auth/login'`, `'/admin/api/auth/refresh'`, `'/admin/api/auth/logout'`, `'/admin/api/config'` (both in `config.ts` and in the stub in `content.ts`), `'/admin/api/schema'`, and the cookie path `'/admin/api/auth'` in `setAuthCookie` and `clearAuthCookie`. Add `AdminPaths` members as needed (`authLogin`, `authRefresh`, `authLogout`, `authCookiePath`, `config`, `schema`).
  - Update the comments in `app.ts` that name `/admin/api`.
- [ ] **Step 5: Run the tests and see them pass.** Same command. Then run the whole api suite unedited: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run`. Expected: PASS, with no existing test file changed.
- [ ] **Step 6: Commit** `feat(api): mount the admin API under createCmsApp's adminPrefix`.

### Task 3: Admin OpenAPI document under a custom prefix

**Files:**

- Modify: `packages/api/src/openapi/document-parts.ts` (`DocumentInput`), `admin-document.ts`, `app.ts` (pass it in)
- Test: `packages/api/src/openapi/__tests__/admin-document.test.ts`

**Interfaces:**

- Consumes: Task 2's `adminPrefix` inside `createCmsApp`.
- Produces:
  - `DocumentInput.adminPrefix?: string` (normalized; absent means `/admin`);
  - `adminExcluded(adminPrefix: string): readonly string[]`. `ADMIN_EXCLUDED` stays equal to `adminExcluded('/admin')`.

- [ ] **Step 1: Write the failing tests** in `admin-document.test.ts`, building the document the way its existing `build(...)` helper does, but with `adminPrefix: '/dashboard'` and routes registered by `createCmsApp({ ..., adminPrefix: '/dashboard' }).app.routes`. (Read how the file gets its routes today; mirror it.)
  - Every documented path starts with `/dashboard/api/`. The content index `/dashboard/api/content` is documented with its gate. MUTATION: keep the module-level `createAdminPaths()`.
  - No documented path starts with `/dashboard/api/auth`, `/dashboard/api/config`, `/dashboard/api/schema` or `/dashboard/api/openapi.json`. MUTATION: build the exclusion from the default prefix only.
  - `[...adminExcluded('/dashboard')].sort()` equals the six keys of the existing `ADMIN_EXCLUDED` assertion with `/admin` replaced by `/dashboard`.
- [ ] **Step 2: Run and watch them fail.**
  Run: `cd packages/api && npx dotenv -e ../../.env.test -- vitest run src/openapi/__tests__/admin-document.test.ts`
  Expected: FAIL on `/admin/api` paths.
- [ ] **Step 3: Implement.** `adminRoutes(registry, paths)` takes the paths. `buildAdminDocument` builds them with `createAdminPaths(input.adminPrefix)`. Wherever exclusion is applied, it uses `adminExcluded(...)`. Pass `adminPrefix` in `app.ts`'s `createOpenApiDocuments` call.
- [ ] **Step 4: Run the tests and see them pass.** The same file, plus `src/openapi/__tests__/document-parity.integration.test.ts`, unedited. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): document the admin API under its prefix`.

### Task 4: The CLI passes the admin prefix everywhere

**Files:**

- Modify: `packages/cli/src/commands/dev.ts`, `build.ts`, `start.ts`, `packages/cli/src/codegen/server-entries.ts`
- Test: `packages/cli/tests/dev.test.ts`, `build.test.ts`, `server-entries.test.ts`

**Interfaces:**

- Consumes:
  - `normalizeAdminPrefix` from `@bobbykim/manguito-cms-api`;
  - `isBackendPath(url, { apiPrefix, adminPrefix })` from `@bobbykim/manguito-cms-api/runtime`.
- Produces: nothing other tasks consume.

- [ ] **Step 1: Write the failing tests.**
  - `dev.test.ts`:
    - Add `normalizeAdminPrefix` to the `@bobbykim/manguito-cms-api` mock, as `normalizePrefix` is: the real function via `importOriginal`.
    - Extend `routeInDev` so it can take an admin prefix. With `admin.prefix: '/dashboard'`, `GET /dashboard/api/config` returns `{ status: 418, body: 'hono' }` and `GET /dashboard/content` returns `{ status: 200, body: 'vite' }`. MUTATION: call `isBackendPath` without `adminPrefix`.
    - `createViteServer`'s config has `define` with `__ADMIN_PREFIX__` `'"/dashboard"'` and `__API_PREFIX__` `'"/api"'`, for `admin.prefix: 'dashboard/'`. MUTATION: no `define`, or the raw prefix.
    - `createCmsApp` receives `adminPrefix: '/dashboard'` at startup **and** on a schema reload. Reuse the file's existing reload test pattern ("adds link constraints again before the push on a schema reload") to drive `onSchemaFileChange`. MUTATION: pass it only in the startup call.
  - `build.test.ts`:
    - In "gives the generated server the prefix the api serves", update the asserted string to the object form.
    - Add a test with `admin.prefix: 'dashboard/'`:
      - the real generated `server.ts` contains `const ADMIN_PREFIX = "/dashboard"`;
      - the generated app setup passes `adminPrefix: config.admin.prefix`;
      - Vite gets `base: '/dashboard/'` and `__ADMIN_PREFIX__: '"/dashboard"'`.

      MUTATION: pass `config.admin.prefix` raw.
  - `server-entries.test.ts`:
    - Update the `isBackendPath` string assertion to `if (isBackendPath(path, { apiPrefix: API_PREFIX, adminPrefix: ADMIN_PREFIX })) {`;
    - Assert `appSetup()` contains `adminPrefix: config.admin.prefix`. MUTATION: omit it, so Lambda and Vercel keep `/admin/api`.
- [ ] **Step 2: Run and watch them fail.**
  Run: `cd packages/cli && npx dotenv -e ../../.env.test -- vitest run tests/dev.test.ts tests/build.test.ts tests/server-entries.test.ts`
  Expected: FAIL on the new cases.
- [ ] **Step 3: Implement.**
  - **dev:** compute `const adminPrefix = normalizeAdminPrefix(config.admin.prefix)`. Pass `adminPrefix` to both `createCmsApp` calls (startup and `onSchemaFileChange`). Call `isBackendPath(url, { apiPrefix, adminPrefix })`. Add `define` to `createViteServer`. Print the panel URL with `adminPrefix`.
  - **build:** use the normalized admin prefix for `base`, `__ADMIN_PREFIX__` and `generateServerEntries`.
  - **`appSetup()`:** add `adminPrefix: config.admin.prefix,`.
  - **Node entry:** the object-form `isBackendPath` call.
  - **start:** print with `normalizeAdminPrefix(config.admin.prefix)`.
- [ ] **Step 4: Run the tests and see them pass.** Same command, then the whole cli suite: `cd packages/cli && npx dotenv -e ../../.env.test -- vitest run`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(cli): serve the admin API and panel under admin.prefix in dev, start, Lambda and Vercel`.

### Task 5: Docs, ADR and changesets

**Files:**

- Create: `docs/adr/api/0015-admin-api-under-admin-prefix.md` (front matter `status: accepted`, the format of `0014-media-reference-count-derived.md`)
- Modify:
  - `docs/adr/api/0002-public-admin-split.md` (a line pointing to 0015);
  - `docs/configuration.md` (the `prefix` bullet under the admin adapter);
  - `packages/api/CONTEXT.md` (its `/admin/api/*` entry);
  - `packages/admin/CONTEXT.md` (its `GET /admin/api/config` entry).
- Modify: `.changeset/backend-paths-api.md` (the new `isBackendPath` signature)
- Create: `.changeset/admin-prefix-api.md` (api **minor**: `adminPrefix`, `normalizeAdminPrefix`, the overlap check), `.changeset/admin-prefix-cli.md` (cli **patch**: #171's fix, "rebuild with `manguito build`")

- [ ] **Step 1: Write the docs and changesets.** In `configuration.md`, state that `admin.prefix` moves the panel and its API (`<prefix>/api`), and name the overlap rule. The ADR records approach A and the rejected B and C from the spec, and links the spec.
- [ ] **Step 2: Check the links.** Run: `pnpm lint:plans docs/superpowers/plans/2026-12-15-admin-api-under-admin-prefix.md docs/superpowers/specs/2026-12-15-admin-api-under-admin-prefix-design.md`. Expected: "Plan checks passed."
- [ ] **Step 3: Commit** `docs: record that the admin API lives under admin.prefix`.

### Task 6: Gates and the end-to-end check

- [ ] **Step 1: Run every gate.** `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`. Expected: all pass.
- [ ] **Step 2: Rerun the spec's measurement.** Do it in a throwaway copy of `apps/sandbox`, placed inside the repo so Vite's `fs.allow` covers the admin package. Use local storage, `admin.prefix: '/dashboard'`, `api.prefix: '/content'` and a fresh database in the test container. Give its `package.json` a unique name, and delete the copy and the database afterwards.
  - Under `manguito dev`: `@vite/env` defines `__ADMIN_PREFIX__` as `"/dashboard"`, and `POST /dashboard/api/auth/login` returns `application/json` 200.
  - Under `manguito migrate`, `manguito build` and `manguito start`: `GET /dashboard` returns HTML, and `POST /dashboard/api/auth/login` returns JSON 200 with `Path=/dashboard/api/auth` on the refresh cookie.
  - Record the results in the PR description.
