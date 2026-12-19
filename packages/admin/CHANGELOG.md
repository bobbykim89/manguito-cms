# @bobbykim/manguito-cms-admin

## 0.7.3

### Patch Changes

- Updated dependencies [cf3579e]
  - @bobbykim/manguito-cms-core@0.15.0

## 0.7.2

### Patch Changes

- Updated dependencies [139413d]
- Updated dependencies [40549de]
- Updated dependencies [a5348b3]
  - @bobbykim/manguito-cms-core@0.14.0

## 0.7.1

### Patch Changes

- Updated dependencies [2defd18]
- Updated dependencies [c0b8184]
  - @bobbykim/manguito-cms-core@0.13.0

## 0.7.0

### Minor Changes

- d79d135: Require Node.js 24 or later. Every package's `engines.node` is now `>=24.0.0`, and projects that `npm create @bobbykim/manguito` scaffolds require Node 24 too, with `@types/node` `^24.0.0`. Node 22 leaves long-term support in April 2027.

  **Breaking:** on Node 22, npm warns that the packages don't support your Node version, and it refuses to install them if you set `engine-strict`. Upgrade to Node 24 first, ideally to 24.24.0 or later, which carries the December 9, 2026 security fixes. In an existing scaffolded project, also raise `engines.node` and `@types/node` in your `package.json`.

### Patch Changes

- e95bdb7: The user and media detail pages now always load their item from the server, instead of showing the copy the list loaded. A user or media item deleted since the list loaded now shows not-found and is dropped from the list, instead of an edit form whose actions all fail. A user whose role changed elsewhere is shown with their current role.

  Both pages also reload when only the id in the URL changes. A load, save, password reset or delete that answers after the page has moved to another id no longer changes that page: it updates the list and reports in a toast. A password reset that finishes after you left never shows its temporary password, and the toast says to reset again.

- 57242ac: The user page in the admin panel is now read-only for any user whose role doesn't rank below yours, not only for your own account. Save, Reset password and Delete always failed with 403 there; the page now says who can change the account instead. For a user whose role was removed from roles.json, the page offers only moving them to a known role, the one change the API accepts.
- 38d2727: Your own user page in the admin panel is now read-only. Saving it always failed with 403, because the API lets only a higher-ranked user edit an account; the page now says so instead of offering a Save button.
- 8ff1225: The admin panel now reads `created_at` and `updated_at` as UTC. The API serves them as Postgres timestamp text with no zone, and `new Date(text)` read that as the browser's local time, so a browser outside UTC showed them shifted by its offset. The user list, content and taxonomy lists, and media detail page are fixed.

  The OpenAPI documents and GraphQL's `DateTime` description now say these timestamps are UTC. GraphQL's description no longer claims ISO 8601 for values it serves as Postgres text. Date field values keep their plain description, since they hold whatever the client stored. No response format changes.

  These timestamps are stamped in UTC whatever the database's time zone (see the change to the timestamp defaults in this release). Rows a database set to a local zone wrote before the upgrade keep that zone's time, and the admin shows them shifted by its offset.

- 37d2a7f: A user page that can't load its user (for example, a deleted user opened by URL, or an unreachable server) now shows the error and a link back to the user list, instead of an empty edit form whose Save, Reset password and Delete all fail.

  The admin API client no longer rejects when the server is unreachable or answers with something other than the `{ ok }` envelope. It returns `NETWORK_ERROR` or `BAD_RESPONSE` instead, so pages show the error rather than hanging on a spinner or a "Saving…" button. Only a 401 from the refresh route logs the user out now; an unreachable server or a 5xx keeps the session.

  Logging out when the request fails now keeps you logged in and says so, instead of showing the login page while the session cookies stay valid. Bulk media delete removes only the items the server deleted, keeps the rest selected, and reports how many failed.

- Updated dependencies [9f868df]
- Updated dependencies [e2c1254]
- Updated dependencies [6a96664]
- Updated dependencies [38d2727]
- Updated dependencies [e7d013a]
- Updated dependencies [d79d135]
- Updated dependencies [9183ca9]
  - @bobbykim/manguito-cms-core@0.12.0

## 0.6.5

### Patch Changes

- e349a88: Codegen quotes schema text safely (#96). An enum value holding an apostrophe, backtick, `${`, backslash or CRLF no longer breaks the generated CHECK constraint or `schema.ts`. A field label or enum option holding a line break or a double quote no longer breaks the generated admin form.
- Updated dependencies [9729712]
  - @bobbykim/manguito-cms-core@0.11.2

## 0.6.4

### Patch Changes

- 27a20fc: Reference fields load their chip labels in one list request instead of reading each linked item in full, and their search now filters by what you type.

  - Chip labels: one `GET /admin/api/<type>?filter[id]=…` per 100 linked items. Before, every chip fetched its whole item, with every paragraph and link.
  - Search: the typeahead sends `search=`, which the list endpoint reads. Before, it sent a `filters[…][like]` parameter the API ignored, so every search returned the first 10 items whatever was typed.

## 0.6.3

### Patch Changes

- Updated dependencies [5dfe7e7]
  - @bobbykim/manguito-cms-core@0.11.1

## 0.6.2

### Patch Changes

- 0e1d589: Paragraph lists in the admin form can now be reordered from the keyboard with move-earlier and move-later buttons on each item. Each item's fields now stay with it when it is moved or removed: an image preview or a reference label no longer shows on the item that took its place.

## 0.6.1

### Patch Changes

- Updated dependencies [9793dd5]
  - @bobbykim/manguito-cms-core@0.11.0

## 0.6.0

### Minor Changes

- 7f5f466: Many-to-many reference fields can be reordered in the admin. Each chip in the list has buttons to move it earlier or later, and the list is saved in that order. Before, changing the order meant removing items and adding them back. The buttons are labelled for screen readers and work from the keyboard: focus stays on the moved chip, so it can be moved again. A list saved before the API de-duplicated links shows each item once.

## 0.5.4

### Patch Changes

- 56bfb56: The content and taxonomy forms show the details of a save refused with `VALIDATION_ERROR`, not only the generic message: an error for a field appears next to that field, and an error inside a paragraph item (such as `cards[0].heading`) is listed with the form's message. Before, only `PUBLISH_VALIDATION_ERROR` details were shown.
- Updated dependencies [7f0bfc6]
  - @bobbykim/manguito-cms-core@0.10.0

## 0.5.3

### Patch Changes

- Updated dependencies [c8a3423]
  - @bobbykim/manguito-cms-core@0.9.0

## 0.5.2

### Patch Changes

- e4017d4: The taxonomy form edits every field type the content form does. Paragraph, reference and media fields on a taxonomy render with their real editors instead of a plain text box, and are loaded and saved.
- Updated dependencies [ccd816a]
  - @bobbykim/manguito-cms-core@0.8.0

## 0.5.1

### Patch Changes

- 7e73e93: Media thumbnails show more than a generic icon. In the media library, the media picker and media field previews, a video shows its first frame (loaded only once it scrolls into view, falling back to an icon if it can't play), and a document shows a coloured type badge (PDF, DOC, XLS, PPT, ZIP, TXT, or its file extension).

## 0.5.0

### Minor Changes

- ae39108: A `one-to-one` paragraph field is edited as a single item (add, edit, remove) instead of a list, and a deprecated `one-to-many` reference uses a single picker. Required for `@bobbykim/manguito-cms-api`'s new relation shapes.

  **Requires `@bobbykim/manguito-cms-api` 0.8.0 or later. Upgrade the two packages together.** With an older api, this admin reads a `one-to-one` paragraph as empty and saves it as `null`, which the older api treats as an empty list and so deletes the stored items.

### Patch Changes

- Updated dependencies [ae39108]
  - @bobbykim/manguito-cms-core@0.7.0

## 0.4.3

### Patch Changes

- Updated dependencies [0241b2b]
  - @bobbykim/manguito-cms-core@0.6.0

## 0.4.2

### Patch Changes

- Updated dependencies [4f79f93]
  - @bobbykim/manguito-cms-core@0.5.0

## 0.4.1

### Patch Changes

- 7a0036e: Close a hole the declarative version model (`core`, previous release) left open: a field marked `removed: true` (a tombstone) is column-backed — its column is retained for older live versions — so every place that filtered on "does this field have a column" was treating it as an ordinary, currently-exposed field.

  **api:** `createFieldKeyMap` now excludes tombstones from the label/column map, and — because `remap` lets an unmapped key pass through unchanged — also actively drops a tombstone's name and column from both directions, so a retained column can no longer be read from a request body or served in a response under its raw column name. The collision check that guards against a label reusing another field's column still runs against the full, tombstone-inclusive map, so a live field colliding with a tombstoned column still fails fast at startup instead of silently losing its column. `GET /admin/api/schema` — the admin panel's only path to schema data — now omits tombstones from every content, taxonomy and paragraph type's `fields`.

  **admin:** `generateFormComponent` (build-time form codegen, run from the CLI directly off parsed schemas) no longer generates an input for a tombstone.

  **db:** no behavior change — `generateFieldColumn` already emitted a tombstone's column correctly (nullable, since an older live version still reads it). Added a regression test pinning that, so a future change can't silently start dropping it.

- Updated dependencies [7a0036e]
  - @bobbykim/manguito-cms-core@0.4.0

## 0.4.0

### Minor Changes

- ffad479: Preview video and open non-image media from the media detail page. Videos now play inline in a real player instead of showing a `▶` placeholder, and PDFs and other files get an "Open in new tab" link so they can actually be viewed — previously a non-image was a dead icon with no way to reach the file.

  PDFs deliberately open in a new tab rather than embedding in an `<iframe>`: embedding storage-hosted files would require widening the admin's Content-Security-Policy with `frame-src` across every admin route, and a link requires no such exception. Inline video needs no CSP change, since `media-src` already permits the storage hosts.

### Patch Changes

- cc4950c: Fix a nested paragraph field rendering an empty block in the admin. A paragraph type may hold a paragraph field of its own (one level, per ADR core/0005); adding one of those inner items produced a block with its header and Remove button but no editable fields, so it could only ever be saved empty.

  The admin builds paragraph sub-forms at runtime with a render function, and that render pass forwarded only the common field props — never the `formComponent` a `ParagraphEmbed` needs. A top-level paragraph field got one from the form view, so only _nested_ paragraphs were affected. The field-to-component mapping and paragraph-form factory now live in their own module (`components/fields/field-registry.ts`) so this wiring is unit-testable, and the nesting case is covered.

## 0.3.1

### Patch Changes

- Updated dependencies [cf9e77a]
  - @bobbykim/manguito-cms-core@0.3.0

## 0.3.0

### Minor Changes

- bec08d5: Add programmatic fields: schema fields whose value is computed at read time by a TypeScript resolver, with no database column.

  Declare a field with `"type": "programmatic"` and bind a resolver in `src/programmatic/` via `programmaticField({ schema, field }, (ctx) => ...)`. Resolvers read same-record data through `ctx.get()` / `ctx.record` and run when an item is read through the public API. Options include opt-in per-field TTL caching (`cache.ttl`), list-endpoint opt-in (`on_list`), a static `fallback`, and a per-resolver `timeout`; a failing or timed-out resolver degrades to its fallback at HTTP 200 rather than failing the response. Bindings are validated at startup, and the field renders as a read-only placeholder in the admin. Supported on content and taxonomy types. See `docs/programmatic-fields.md`.

### Patch Changes

- Updated dependencies [bec08d5]
  - @bobbykim/manguito-cms-core@0.2.0

## 0.2.0

### Minor Changes

- 92b4d59: Fix the admin panel failing (404 in `manguito dev`, unbuildable in `manguito build`) in installed projects. `dev`/`build` build the admin by running Vite against the admin package, but it previously shipped only `dist/`. The admin package now publishes its Vite source (`index.html`, `src/`, `public/`, `vite.config.ts`) and promotes its build toolchain (`vite`, `@vitejs/plugin-vue`, `@tailwindcss/vite`, `tailwindcss`) to dependencies, and the CLI is aligned to Vite 8 to match the admin. `dev`/`build`/`start` behavior is unchanged.

## 0.1.1

### Patch Changes

- 47e5bd6: Fix `npx @bobbykim/manguito-cms-cli` failing with "Cannot find module 'typescript'". The CLI uses `tsup`/`vite` at runtime to build user projects, but `typescript` (required by `tsup`) was only a devDependency, so it was missing from installs. `typescript` is now a runtime dependency, and the duplicated `tsup` devDependency was removed.

  Fix `manguito init` generating an invalid `manguito.config.ts`. The chosen storage adapter was interpolated as a bare word (`storage: local,` — an undefined identifier) instead of a factory call. The scaffolder now emits the correct `createLocalAdapter()` / `createS3Adapter()` / `createCloudinaryAdapter()` call, imports only the chosen adapter, and writes the matching storage variables into `.env.example`.

  Scaffolded projects now include `@types/node` and set `types: ["node"]` in `tsconfig.json`, so `manguito.config.ts` (which reads `process.env`) typechecks cleanly out of the box.

  Also add `homepage`, `repository`, `license` (MIT), and `author` metadata to all packages.

- Updated dependencies [47e5bd6]
  - @bobbykim/manguito-cms-core@0.1.1

## 0.1.0

### Minor Changes

- e79ac5e: Initial public release (0.1.0).

  Schema-driven headless CMS: define content types as JSON/YAML and the database
  tables, REST API, and admin panel are generated from them. Includes the schema
  parser and field-type registry (core), Drizzle/Postgres codegen and migrations
  (db), the Hono API with route generation, storage adapters, and JWT auth (api),
  the Vue 3 admin panel (admin), and the `manguito` CLI — `init`, `dev`, `build`,
  `start`, `validate`, `migrate`, `createsuperuser`, and user management (cli).
  Ships with user documentation (README, configuration and schema-authoring
  guides) and accurate project scaffolding templates.

### Patch Changes

- Updated dependencies [e79ac5e]
  - @bobbykim/manguito-cms-core@0.1.0
