# @bobbykim/manguito-cms-api

## 0.13.0

### Minor Changes

- 80135c9: Reserve `/uploads`, where uploaded files are served, and add `isAdminPanelPath` to the runtime exports.

  - **Breaking:** `createCmsApp` and `findPrefixOverlap` now refuse an admin prefix or an api prefix that is `/uploads`, lies under it, or contains it. Under `manguito dev` and the Node server `manguito build` generates, such a prefix hid either the admin panel or every uploaded file behind the other (#182). The refusal applies on every target, including Lambda and Vercel, where nothing serves `/uploads`, so a project there that used such a prefix must move it, such as to `/admin` or `/api`. `manguito build` reports it before deploying; an app that calls `createCmsApp` directly throws at startup.
  - `isAdminPanelPath(url, adminPrefix)` (from `@bobbykim/manguito-cms-api/runtime`) is true for the admin prefix and paths under it as whole segments.

- cf3579e: The public API no longer lists or serves media on its own. `GET <prefix>/media` and `GET <prefix>/media/:id` are removed: they returned every media item with its address, including files only drafts use and uploads never attached to anything. Media still reaches readers embedded in content and taxonomy responses, and the admin media routes don't change.

  Media embedded in public REST responses no longer has `reference_count`. The count included drafts, so a published item could reveal that unpublished items use the same file. Public reads also run one query fewer. The admin media routes keep the count.

  Requests that no route matches now get 404 `{ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }` instead of Hono's plain-text `404 Not Found`.

  **Upgrade notes:**

  - `GET <prefix>/media` and `GET <prefix>/media/:id` now answer 404 `NOT_FOUND`. Read media from the content and taxonomy responses that embed it, or from the admin media routes.
  - Don't rely on `reference_count` in public responses; it is gone.
  - The public OpenAPI document no longer has the media paths, and names embedded media `PublicMedia` instead of `MediaItem`. The admin document is unchanged.

### Patch Changes

- Updated dependencies [cf3579e]
  - @bobbykim/manguito-cms-core@0.15.0
  - @bobbykim/manguito-cms-db@0.5.1

## 0.12.0

### Minor Changes

- 4a0010f: `createCmsApp` takes `adminPrefix` (`admin.prefix`) and mounts the admin API under it, at `<adminPrefix>/api` (`/admin/api` by default). The auth routes, the refresh cookie's path, the password-change exemption and the admin OpenAPI document move with it. `normalizeAdminPrefix` and `findPrefixOverlap` are exported.

  **Breaking for some configs:** an admin prefix that overlaps `prefix` or `/graphql` is now refused at startup, in either direction. This includes an `api.prefix` nested under the admin prefix, such as `/admin/v1` next to the default `/admin`, which used to work. Move one of the two prefixes so neither contains the other.

- 833ba70: Export `isBackendPath(url, { apiPrefix, adminPrefix })` from `@bobbykim/manguito-cms-api/runtime`: whether a request belongs to the API (the public prefix, the admin API at `<adminPrefix>/api`, or GraphQL) rather than the admin panel. Prefixes match only whole path segments, so a prefix of `/a` no longer claims `/admin`.
- 2785582: Export `normalizePrefix`, the function the api uses to turn `api.prefix` into the prefix its routes carry, so tools can print and route on the same paths the server serves.
- 139413d: A filter value that doesn't fit its field now gets a 400 `INVALID_FILTER_VALUE` naming the field and the format it expects, instead of a 500 `INTERNAL_ERROR`. This applies to public content and taxonomy lists, admin lists and GraphQL collections (#173). The accepted formats are:

  - a UUID (`8-4-4-4-12` hex, any case) for ids and references;
  - for dates and `created_at` / `updated_at`, a date or date-time written `YYYY-MM-DD[(T| )HH:MM[:SS[.ffffff]]][Z|±HH:MM]`, such as `2026-01-31`, `2026-01-31T09:30:00Z`, or `2026-01-31 09:30:00` as dates read back;
  - a whole number within Postgres's integer range for integers, with an optional leading `-`;
  - a plain decimal number for floats, such as `12.5`;
  - `true` or `false` for booleans;
  - for text fields, any text without the character U+0000, which Postgres can't store.

  The OpenAPI documents list the new code, and the `filter` parameter describes the formats.

  **Upgrade notes:**

  - Some values Postgres used to accept now get a 400, because the formats are strict and documented:

    - booleans in any other spelling: `True` or `TRUE` (Python's `requests` sends `str(True)`), `yes`, `no`, `t`, `f`, `1` or `0`;
    - integers with a `+` sign or surrounding spaces, such as `+5`;
    - decimals in exponent form or without a leading digit, and `NaN`: `1e3`, `.5`;
    - date words and other date styles: `yesterday`, `Jan 1 2026`, a lower-case `t` separator;
    - timestamps with more than six fraction digits (for example nanosecond values from Java's `Instant`), or an offset written `+0530` or `+05` rather than `+05:30`;
    - UUIDs in braces or without hyphens.

    Send the documented form instead.

  - GraphQL reports a bad filter value as an error with `extensions.code` `INVALID_FILTER_VALUE`. The GraphQL schema itself is unchanged.

- 24d45a7: `createGraphQLHandler` builds the working schema's field-key maps from its `registry` itself. Called directly with a version projection, it used to hand programmatic resolvers that version's field names unless the caller also passed `currentFieldKeyMaps`; resolvers now always read the working schema's names, as they do under `createCmsApp` (#165).

  **Upgrade note:** the `currentFieldKeyMaps` option of `createGraphQLHandler`'s `versioning` argument is removed. A direct caller that passes it gets a TypeScript error until that property is deleted; nothing else changes. `createCmsApp` users are unaffected.

- 40549de: Storage adapters take an optional `public_url`, so media can be served from a domain you own, such as a CloudFront distribution in front of a private S3 bucket, instead of the provider's own address:

  - S3: `<public_url>/<key>`
  - Cloudinary: `<public_url>/<type>/upload/<key>`
  - Local: `<public_url>/uploads/<key>`

  An invalid `public_url` stops the app at startup, with an error naming the adapter.

  Media addresses are now built from each file's storage key whenever media is read: in the media routes, in content that embeds media, and in GraphQL. Setting or changing `public_url` therefore moves every media item at once, including files uploaded before this release, whose keys are recovered from their stored addresses. Uploads save the key in the new `media.storage_key` column. Deleting media removes its file by that key, so a `public_url` with a path still deletes the right file. Media responses never include the key.

  **Upgrade notes:**

  - Run `manguito migrate` after upgrading. It adds `media.storage_key`. Until it runs, media uploads and deletes fail; a failed delete removes nothing.
  - `createGraphQLHandler` takes a new required `storage` argument after `db`, so GraphQL builds the same media addresses as REST. `createCmsApp` users are unaffected.
  - The local adapter's `delete` and `stat` no longer strip a leading `uploads/` from the key they're given.

- c2031fc: Public taxonomy collections take the same query options as content lists: `sort_by`, `sort_order`, `filter[...]` and `include`, checked against the served version's own field names. The single-term route takes `include`. GraphQL taxonomy lists take `sortBy`, `sortOrder` and `filter`, and the public OpenAPI document describes the new parameters and their errors.

  GraphQL filters no longer list many-to-many references, on content or taxonomy types: such a field has no column, so filtering on it failed with an internal error.

  **Upgrade notes:**

  - Taxonomy routes used to ignore these parameters. An unknown `sort_by`, filter field or `include` name on a taxonomy list or term now gets a 400 (`INVALID_SORT_FIELD`, `INVALID_FILTER_FIELD`, `INVALID_INCLUDE_FIELD`), as on content lists.
  - With GraphQL enabled, each taxonomy type now also owns the GraphQL names `<Type>Filter` and `<Type>SortField`. A schema type or programmatic field that produces one of them, such as a content type `tag_filter` next to a taxonomy `tag`, now stops startup with a named collision error. Rename that schema's machine name segment, or the programmatic field.

### Patch Changes

- a5348b3: The `Warning: 299` header on an unversioned path now says the path will change "when a new version is created" instead of "is cut", matching `manguito version:create`.
- Updated dependencies [d48b751]
- Updated dependencies [139413d]
- Updated dependencies [40549de]
- Updated dependencies [40549de]
- Updated dependencies [c9d50cb]
- Updated dependencies [a5348b3]
  - @bobbykim/manguito-cms-db@0.5.0
  - @bobbykim/manguito-cms-core@0.14.0

## 0.11.0

### Minor Changes

- 2defd18: Typed programmatic fields in GraphQL and OpenAPI, and batch resolvers that fetch many items with one upstream call.

  **Breaking:** GraphQL list queries that select a programmatic field without `on_list: true` now return `null` with a `PROGRAMMATIC_NOT_ON_LIST` warning in `extensions.warnings`. The same applies to any row reached through a relation, including under a single-item query (for example `post(slug:) { author { bio } }`): only the row a single-item root query returns resolves a field without `on_list`. Set `on_list: true` to keep the old behaviour.

  REST keeps its shared limit of 10 per-item resolver calls in flight per list.

  A batch field matches on `id`, `slug`, or a `text/plain`, `integer` or `enum` field. `float` fields and removed fields are rejected at startup, as is a `batch` without a `fetch` function. A programmatic field on a paragraph type stays `null` in GraphQL without a warning.

### Patch Changes

- b9c99e1: GraphQL: a single-item query keeps its per-item programmatic resolver when a list query in the same request selects the same field. Before this fix, the single item ran in list mode through `batch.fetch`.
- 9ef259d: The batch `match.field` rule now comes from core's `matchableFieldNames`; behaviour unchanged.
- b0ef420: Programmatic `returns` validation is bounded by the field's `timeout`: an async refinement that never settles now gives `fallback` instead of holding the response.
- Updated dependencies [2defd18]
- Updated dependencies [c0b8184]
  - @bobbykim/manguito-cms-core@0.13.0
  - @bobbykim/manguito-cms-db@0.4.1

## 0.10.0

### Minor Changes

- d79d135: Require Node.js 24 or later. Every package's `engines.node` is now `>=24.0.0`, and projects that `npm create @bobbykim/manguito` scaffolds require Node 24 too, with `@types/node` `^24.0.0`. Node 22 leaves long-term support in April 2027.

  **Breaking:** on Node 22, npm warns that the packages don't support your Node version, and it refuses to install them if you set `engine-strict`. Upgrade to Node 24 first, ideally to 24.24.0 or later, which carries the December 9, 2026 security fixes. In an existing scaffolded project, also raise `engines.node` and `@types/node` in your `package.json`.

- 89fe5ec: The api serves real OpenAPI documents. `GET /api/openapi.json` describes every public route, and `GET /admin/api/openapi.json` describes the admin routes the signed-in user's role may call, with request bodies and response schemas built from the schema registry. Each document is built on its first request and cached for the life of the app. **Breaking:** the `@bobbykim/manguito-cms-api/codegen` export (`generateRoutes`, `generateContentSchema`, `fieldToZodSchema`) is removed; the served documents replace it.

  `manguito build` and `manguito dev` no longer generate `routes.ts`, which nothing used. Existing projects can delete their leftover `.manguito/routes.ts` and `dist/generated/routes.ts`; the CLI doesn't remove them.

### Patch Changes

- ce83d0f: Admin content and taxonomy lists now refuse a non-empty `include` with a message that says where the relations are: "Admin lists return stored rows and don't expand relations. Get the item from /admin/api/content/{type}/{id} for its paragraphs and references." Before, a list that had rows refused every relation name as "not a valid relation field", while an empty list accepted it. The error code is still `INVALID_INCLUDE_FIELD`.

  A list row stays the item's stored row: paragraph and many-to-many fields are left out, and media and one-to-one references stay ids. That is now recorded as intended in the api glossary.

- 6cf4ac7: Two overlapping saves of one item's many-to-many field no longer leave links from both saves. Each save now replaces the links in one transaction and holds a lock on that item's links while it does, so the item ends with the list from whichever save finished last. On Neon's HTTP driver the save goes as one batch, which Neon runs as a single transaction.
- d39f217: Two overlapping saves of one item's paragraph field no longer leave paragraphs from both saves, or release the old paragraphs' media twice. Each save now replaces the field's paragraphs, nested ones included, in one transaction and holds a lock on that field while it does. The media it reports as removed are the ones its own delete removed. Deleting an item's paragraphs takes the same lock, so a save that overlaps the delete can't leave nested paragraphs without their parent. If a paragraph insert fails, the field keeps its old paragraphs instead of losing them.
- 9f868df: Media reference counts are now worked out from the content that holds each media file whenever media is read, instead of being stored and adjusted on every save. They no longer go wrong when a save leaves some fields untouched, overlaps another save of the same item, or fails partway, so an image an item still shows can no longer read as unused and be deleted. Counts left wrong by earlier versions correct themselves. Media embedded in public content responses carry the same count. The `reference_count` column stays in the database but is no longer read or written. `MediaRepository` no longer has `incrementReferenceCount` or `decrementReferenceCount`.

  Run `manguito migrate` before starting a version whose schema adds a type or a media field: the count reads every table and column that holds media, so until the migration runs, media reads and public reads that embed media fail.

- 6a96664: Creating a user with an email another user already has, or changing a user's email to one, now answers `409 EMAIL_CONFLICT` instead of `500 INTERNAL_ERROR`. The API lowercases emails before storing them, so an email that differs only in letter case from one the API stored conflicts too. Core's `ErrorCode` gains `EMAIL_CONFLICT`, and the admin OpenAPI document lists it on `POST /admin/api/users` and `PATCH /admin/api/users/{id}`.
- 38d2727: Creating or editing a user through the API now refuses a malformed email with `422 VALIDATION_ERROR`, as `manguito createsuperuser` and `manguito dev` already did. A user whose stored email predates the check can still be edited while their email is sent back unchanged. Core exports `isValidEmail`, the one format check the API and the CLI now share.
- d3083c8: An `:id` that is not a UUID in its hyphenated form (`8-4-4-4-12` hex digits, any letter case) now gets the route's own `404 NOT_FOUND` on every `:id` route of the public and admin APIs, before any database query runs. It used to fail inside the database and come back as `500 INTERNAL_ERROR`. A GraphQL taxonomy lookup by such an id now returns `null` instead of an error.
- 38d2727: Admin routes no longer answer 500 to a JSON body that isn't an object. A body of `null` on the user, login and media routes, or malformed JSON on the content and taxonomy writes, now gets `422 VALIDATION_ERROR` (login and change-password keep their `401 INVALID_CREDENTIALS`). A taxonomy `POST` with a body of `null` no longer creates an empty term, and a user `PATCH` whose body isn't a JSON object is refused instead of saving nothing.
- b809880: Count the media a save stored even when it fails partway. Each paragraph field and many-to-many field is saved in its own transaction. When a later field failed, the item row and the fields already saved stayed stored, but none of their media count changes were applied, so an image an item showed could stay counted as unused. The media those stored parts added are now counted before the error is returned. Their removals are still skipped on a failed save, so a failed save never lowers a count, though it can leave one too high.
- e7d013a: **Breaking:** every media field's foreign key (`image`, `video`, `file`) is now `ON DELETE RESTRICT`; it was `SET NULL`. Run `manguito migrate` to apply it. The database now refuses to delete media that content still holds. Before, a save that added an image just after the media delete route's in-use check lost the image when the delete went through, and a required media field turned the same race into a 500. `DELETE /admin/api/media/:id` answers 409 `MEDIA_IN_USE` in that case too. Media held only by paragraph rows no item reaches (their item is gone, or their field was removed from the type) is still deleted: the delete clears it from those rows, as `SET NULL` did, or removes a row whose required media column holds it. The route now removes the media row before its file in storage, so a refused delete keeps the file. If storage then fails to remove the file, the delete still succeeds and the leftover file is logged; the route no longer answers 502 `STORAGE_ERROR`.
- 9183ca9: `manguito createsuperuser`, the first-run admin prompt in `manguito dev`, and `manguito users promote` / `demote` now trim and lowercase the email, as the API does. A superuser created as `Admin@Example.com` used to be stored as typed: they couldn't log in, and the API's duplicate-email check didn't catch them. Core exports `normalizeEmail`, the one rule the API and the CLI now share.

  Login, the CLI's user lookups and `createsuperuser`'s duplicate check now match stored emails case-insensitively, so a superuser an older CLI stored as typed can log in and is still found. The first-run admin prompt in `manguito dev` now checks the email's format and refuses one another user already has, as `createsuperuser` does, instead of crashing on the database's unique constraint.

- 99e21bc: A content or taxonomy create now stores the item, its paragraphs and its many-to-many links in one transaction. Before, each field was saved on its own after the item. When a later field failed, the item and the fields saved before it stayed stored while the request returned 500, so a retry failed on the slug the first attempt held, or created a duplicate. And while the fields were being saved, an item created as published could already be read without them. Now nothing is readable until the whole create has committed, and a create that fails stores nothing. Updates still save each field on its own, and keep what they saved when a later field fails.

  An update that overlaps the item's deletion now answers 404. Before, it answered 200 even though nothing was kept, or 500 when a many-to-many link failed its foreign key, and could leave paragraph rows for the deleted item. If the item is gone by the time a paragraph field is saved, the save removes the rows it just inserted, in the same transaction.

- 57242ac: Editing a user no longer logs them out unless their role actually changes. The admin panel sends the user's current role with every save, so fixing a user's email used to revoke all their sessions.
- 8ff1225: The admin panel now reads `created_at` and `updated_at` as UTC. The API serves them as Postgres timestamp text with no zone, and `new Date(text)` read that as the browser's local time, so a browser outside UTC showed them shifted by its offset. The user list, content and taxonomy lists, and media detail page are fixed.

  The OpenAPI documents and GraphQL's `DateTime` description now say these timestamps are UTC. GraphQL's description no longer claims ISO 8601 for values it serves as Postgres text. Date field values keep their plain description, since they hold whatever the client stored. No response format changes.

  These timestamps are stamped in UTC whatever the database's time zone (see the change to the timestamp defaults in this release). Rows a database set to a local zone wrote before the upgrade keep that zone's time, and the admin shows them shifted by its offset.

- 40a1706: Fix two gaps in editing a user through `PATCH /admin/api/users/:id`.

  - **The role check now covers the user's current role.** When a request gave the user a new role, the hierarchy check compared the acting user only with that new role. A manager could demote an admin, and an admin could demote themselves by writing their own id in upper case. Now the acting user must outrank both the user's current role and the role the request gives them. An admin can therefore no longer change another admin's role, which is the documented rule; editing an admin without changing the role was already refused.
  - **An empty email is refused.** An email that is empty, whitespace or not a string now gets `422 VALIDATION_ERROR` instead of being saved as `''`. The admin OpenAPI document lists the 422.

- 39da529: `created_at` and `updated_at` written by the content and media repositories and by paragraph rows now use the database's `now()`, the same clock as the columns' defaults. Before, they were sent as a JS `Date`, which node-postgres sends as the server's local time, and the `timestamp` column dropped the offset. A server outside UTC therefore stored its own wall clock, hours away from rows the database stamped itself.

  Servers running in UTC, such as AWS Lambda, are not affected. On a server outside UTC, rows written before this release keep its local time. Until those values are corrected, sorting by `created_at` or `updated_at` interleaves them with newer rows, and the first edit of an older row can move its `updated_at` backwards.

- 7e0b483: `created_at` and `updated_at` are now stamped in UTC whatever the database's time zone. The API's writes, the generated column defaults and the seeder use `timezone('utc', now())` instead of `now()`, which stamped the database session's local time into these `timestamp` columns, so a database set to a local zone stored its wall clock while the admin read the text as UTC. A UTC database time zone is no longer required. The generated defaults change on every table, so run `manguito migrate` after upgrading; the migration only sets new column defaults. Rows written before the upgrade are not converted.
- Updated dependencies [9f868df]
- Updated dependencies [e2c1254]
- Updated dependencies [105c361]
- Updated dependencies [6a96664]
- Updated dependencies [38d2727]
- Updated dependencies [e7d013a]
- Updated dependencies [d79d135]
- Updated dependencies [9183ca9]
- Updated dependencies [7e0b483]
  - @bobbykim/manguito-cms-core@0.12.0
  - @bobbykim/manguito-cms-db@0.4.0

## 0.9.6

### Patch Changes

- 9729712: ES module projects get ES module type declarations. Each export pointed `import` and `require` at the same `.d.ts`, which TypeScript reads as CommonJS, so a `"type": "module"` project with `NodeNext` resolution (the `create-manguito` default) mixed drizzle-orm's CommonJS and ES module types. Passing drizzle's `sql` to the db then failed to type-check. Each export now has its own `import` and `require` types (#72).
- 4cea14b: Generated routes quote a type's label and a singleton's base path safely (#68). A label such as `Author's Note`, or a singleton `default_base_path` with an apostrophe, used to end its single-quoted string and make the generated routes file invalid, which broke `manguito build` and `manguito dev`.
- Updated dependencies [e349a88]
- Updated dependencies [9729712]
  - @bobbykim/manguito-cms-db@0.3.2
  - @bobbykim/manguito-cms-core@0.11.2

## 0.9.5

### Patch Changes

- Updated dependencies [b24ace2]
  - @bobbykim/manguito-cms-db@0.3.1

## 0.9.4

### Patch Changes

- ae78f83: Overlapping saves of one item no longer store a link twice.
- Updated dependencies [5dfe7e7]
- Updated dependencies [4319762]
  - @bobbykim/manguito-cms-core@0.11.1
  - @bobbykim/manguito-cms-db@0.3.0

## 0.9.3

### Patch Changes

- e937dff: Deleting an item no longer fails when only its own paragraph refers back to it. A field named `constructor` (or any prototype key) is no longer mistaken for present in a request body. Paragraph rows that share a position now read in id order, a link stored twice reads once at its first position, and the admin edit read loads its relation fields in parallel. When such a delete fails after the item's paragraphs were removed, the media only those paragraphs used is released, and media the item still uses in its own fields stays counted.

## 0.9.2

### Patch Changes

- Updated dependencies [9793dd5]
  - @bobbykim/manguito-cms-core@0.11.0
  - @bobbykim/manguito-cms-db@0.2.1

## 0.9.1

### Patch Changes

- Updated dependencies [392f23a]
  - @bobbykim/manguito-cms-db@0.2.0

## 0.9.0

### Minor Changes

- 7f0bfc6: A `many-to-many` list now keeps the order it was saved in: saves store each link's position, and the admin edit read and the public REST and GraphQL reads return links in that order. Links saved before this change read in id order until the item is next saved. An id repeated in a save is stored once, at its first position, where it used to create duplicate links; duplicates already stored go at the item's next save. Saving a list now takes one INSERT instead of one per link.

  **Run `manguito migrate` before deploying this version.** Every read and write of a type with a many-to-many field now uses the `order` column it adds; until it exists, those requests fail.

- 53ae9ec: Admin writes check every value before writing anything, at the top level and inside paragraph items. A value of the wrong type, text longer than its column, a number its column cannot hold, or an enum value outside its set used to reach Postgres and fail with a 500, and inside a paragraph item it failed after the field's old items were already deleted. Such a value is now rejected with 422 `VALIDATION_ERROR`, naming each field by path (`cards[0].heading`).

  The schema's declared rules (`pattern`, `min` and `max`, `max` items) are now enforced by the API for every client, as the admin form already did in the browser. An API client that stored values outside them now gets a 422.

  An empty string sent for a `date`, number or `enum` field is stored as `null`. Clearing a date in the admin form used to fail with a 500. A `float` is accepted as a number or as the decimal string a read returns for it (`"9.9900"`), so an item read and sent back unchanged still saves. An optional text field left blank (`""`) is not tested against its `pattern`, and a `pattern` that does not compile is skipped.

### Patch Changes

- Updated dependencies [7f0bfc6]
  - @bobbykim/manguito-cms-core@0.10.0
  - @bobbykim/manguito-cms-db@0.1.10

## 0.8.4

### Patch Changes

- Updated dependencies [c8a3423]
  - @bobbykim/manguito-cms-core@0.9.0
  - @bobbykim/manguito-cms-db@0.1.9

## 0.8.3

### Patch Changes

- cfe58c1: The route schemas generated into `.manguito/routes.ts` agree with the API on two more points. A field the API stores and returns as null is typed `.nullable()` as well as `.optional()`: a "one" relation, and any field whose column is nullable. List relations (empty is `[]`) and optional booleans (NOT NULL with a default) stay non-null. The content and taxonomy DELETE routes document the 409 `ITEM_IN_USE` response.

## 0.8.2

### Patch Changes

- e4017d4: Taxonomy types now fully support relation fields in the admin API. The taxonomy edit read returns paragraph fields and many-to-many link ids, as the content edit read does, and taxonomy create and update save many-to-many links, which were silently dropped before. An update still leaves relation fields absent from its body untouched.

  Publishing through a PATCH that leaves out a required paragraph or many-to-many field now sees that field's stored value, for content and taxonomy types. Before, such a field always read as missing, and the publish was refused unless the body repeated it.

- Updated dependencies [ccd816a]
- Updated dependencies [ccd816a]
  - @bobbykim/manguito-cms-core@0.8.0
  - @bobbykim/manguito-cms-db@0.1.8

## 0.8.1

### Patch Changes

- 125d91a: Admin writes now refuse, with a 422 naming the field, inputs that used to fail part-way through a write with a 500:

  - an id that points at nothing, in a reference or a media field, at the top level or inside a paragraph item. Message: `Relation fields refer to items that do not exist`, e.g. `tags[1]`, `cards[0].card_tag`, `cards[0].card_image`;
  - a paragraph item missing a required field. Message: `Required fields are missing`, e.g. `cards[0].card_tag`.

  Both are checked before anything is written, so the existing links and paragraph rows are kept. A whitespace-only value now counts as missing inside paragraph items too, matching the top-level required check.

## 0.8.0

### Minor Changes

- ae39108: **Before upgrading:** older admin releases let a `one-to-one` paragraph field hold several items. After this release such a field reads as its first item (lowest `order`), and the next write of that field (every admin save sends it) keeps only that one and deletes the rest. To find affected parents, run this against each paragraph table used by a `one-to-one` paragraph field:

  ```sql
  SELECT parent_id, parent_field, count(*) FROM <paragraph table> GROUP BY parent_id, parent_field HAVING count(*) > 1
  ```

  and check the rows whose `parent_field` is a `one-to-one` paragraph field. Where a list was intended, change that field's `rel` to `one-to-many` before upgrading.

  **Breaking:**

  - A `one-to-one` paragraph is now an object (or `null`) in REST responses, admin responses and GraphQL; it was a one-item array. Update any client that reads it as an array, e.g. `field[0]`.
  - In GraphQL, a deprecated `one-to-many` reference is a single object, matching REST.
  - Admin writes validate relation shapes and answer 422 `VALIDATION_ERROR` for a wrong one. A one-item array for a one-item field, previously accepted, is now rejected, as is a reference id that is not a UUID.
  - Deleting an item that a required reference still uses answers 409 `ITEM_IN_USE` with where it is used, instead of a 500.
  - Unexpected errors answer `"Internal server error"`; they no longer include the underlying message, which could contain SQL and values.

  **Fixes:**

  - A `one-to-one` paragraph sent as an object is stored; it was silently dropped.
  - An update that leaves out a paragraph or many-to-many field no longer erases it.

  Run `manguito migrate` after upgrading (see the core changeset).

### Patch Changes

- Updated dependencies [ae39108]
  - @bobbykim/manguito-cms-core@0.7.0
  - @bobbykim/manguito-cms-db@0.1.7

## 0.7.0

### Minor Changes

- 22d644a: Treat a field's storage column as its identity, so older API versions serve
  renamed fields correctly.

  - A media field renamed since an older version was cut is now served on that
    version, resolved, under that version's name. It used to be missing from the
    response.
  - A reference renamed since an older version was cut can now be `?include=`d on
    that version, under that version's name. It used to return 400 whichever name
    was used.
  - A removed (tombstoned) reference or media field that an older live version
    still exposes can now be `?include=`d on that version. It stays refused on
    the current version.
  - A version whose field name equals a different field's name or column no
    longer serves that other field's data.
  - Two schema shapes that used to stop the app at startup now start and map
    correctly: a field named after another field's column, and a live field
    named after a removed field's retained column.
  - Programmatic resolvers now read a record in the current schema's field names
    on every version, over both REST and GraphQL, so a value cached for one
    version is valid on all of them. On an older version, `ctx.get('<current
name>')` used to be `undefined`.
  - GraphQL `filter: { createdAt: … }` and `updatedAt` now work. They used to
    fail with an internal error.
  - In REST responses, a relation whose storage column differs from its field
    name now appears at its column's position in the object, not at the end.
    Keys and values are unchanged.

## 0.6.0

### Minor Changes

- 0241b2b: Serve every live schema version over GraphQL.

  Each live version gets its own schema at `/graphql/<version>`, built from that
  version's projection: field names come from the labels that version exposes,
  nullability from its own requiredness, and a field renamed or removed since
  carries `@deprecated` naming what replaced it. `/graphql` still floats to the
  current version — it is not a new route — but it is not byte-identical to
  its pre-versioning behavior either: the two bug fixes below (tombstoned
  fields, the sort enum) apply to it too. A project that has never cut a
  version still gets `/graphql/v1` alongside `/graphql` — both serve the same,
  single live version — the same way the REST surface already aliases an
  unversioned project onto `v1`. **Re-run `manguito build` after upgrading** so
  the baked version model carries the new `required` field.

  `VersionProjection` gains `required` so each version states its own
  nullability. Borrowing the current schema's flag would emit a non-null GraphQL
  type over rows holding nulls and null out the whole parent object.

  Also fixes two bugs on the GraphQL surface: tombstoned fields (`removed: true`)
  were built into the schema and served their retained data, and the sort enum
  offered `title` on types that have no field with that label — the field is
  now excluded from the sort enum instead, so an attempt to sort by it is
  rejected as an invalid sort field (masked by GraphQL's error handling as a
  200 with an `INTERNAL_SERVER_ERROR`), rather than reaching SQL at all.

  Two further fixes, both user-visible: a renamed media or reference field's
  resolved object was discarded from the record handed to a programmatic
  resolver on an older live version, so `ctx.get(...)` saw nothing where REST
  presents a resolved object; and the field-key map's collision check falsely
  rejected a field renamed back onto its own column's name while an intermediate
  version was still live, making `createCmsApp` throw at startup for every
  version at once.

### Patch Changes

- Updated dependencies [0241b2b]
  - @bobbykim/manguito-cms-core@0.6.0
  - @bobbykim/manguito-cms-db@0.1.6

## 0.5.0

### Minor Changes

- 33ab5f7: Every live schema version of the public read contract now gets its own route prefix — `/api/v1/blog` and `/api/v3/blog` serve the same database row under whatever field names that version's schema declared, so a consumer can pin a version and keep receiving its exact shape after later versions are cut.

  `/api/*` with no version segment still works: it resolves to the current version. Once more than one version is live, it (and any older live version's own prefix) carries `Deprecation: true` and a `Link: <...>; rel="successor-version"` naming the current version's root; the unversioned path additionally carries a `Warning: 299` explaining that it floats and will move under the consumer the next time a version is cut. A project that has never cut a version sees no new headers, and no previously-working URL changes behaviour — though `/api/v1/*` and the version-segment catch-all's JSON responses are new surface that did not exist before this release. A version number that was cut and later retired answers `410 VERSION_RETIRED`; one that was never cut answers `404 VERSION_NOT_FOUND` — both in the standard `{ ok, error }` envelope, naming the live versions.

  Media and the OpenAPI document are not versioned: `MediaItem` is a fixed shape the schema never touches, and one OpenAPI document already describes every live version.

  The version model is computed by `manguito build` (and by `manguito dev`, on first start and every hot reload) and baked beside the generated registry, since the api has no filesystem access to the schema at runtime — every generated server always passes a real model, single-version or not. The api's own identity-model fallback (`current: 'v1', live: ['v1'], projections: {}`) only ever applies to a `createCmsApp({ ... })` call built by hand with `versions` omitted entirely, so that caller keeps working unversioned; it is not something a generated project ever falls back to. Either way, an existing project that has never run `version:cut` keeps every previously-working URL behaving exactly as before.

  Known boundary: paragraph types have no per-version projection, so nested paragraph content, programmatic fields and many-to-many references always follow the current schema's field names, regardless of which version prefix served the request. `manguito version:diff` does report a paragraph field's rename, which the served contract will not honour — pin-and-diff workflows should not rely on it for paragraph fields.

## 0.4.3

### Patch Changes

- Updated dependencies [4f79f93]
  - @bobbykim/manguito-cms-core@0.5.0
  - @bobbykim/manguito-cms-db@0.1.5

## 0.4.2

### Patch Changes

- 7a0036e: Close a hole the declarative version model (`core`, previous release) left open: a field marked `removed: true` (a tombstone) is column-backed — its column is retained for older live versions — so every place that filtered on "does this field have a column" was treating it as an ordinary, currently-exposed field.

  **api:** `createFieldKeyMap` now excludes tombstones from the label/column map, and — because `remap` lets an unmapped key pass through unchanged — also actively drops a tombstone's name and column from both directions, so a retained column can no longer be read from a request body or served in a response under its raw column name. The collision check that guards against a label reusing another field's column still runs against the full, tombstone-inclusive map, so a live field colliding with a tombstoned column still fails fast at startup instead of silently losing its column. `GET /admin/api/schema` — the admin panel's only path to schema data — now omits tombstones from every content, taxonomy and paragraph type's `fields`.

  **admin:** `generateFormComponent` (build-time form codegen, run from the CLI directly off parsed schemas) no longer generates an input for a tombstone.

  **db:** no behavior change — `generateFieldColumn` already emitted a tombstone's column correctly (nullable, since an older live version still reads it). Added a regression test pinning that, so a future change can't silently start dropping it.

- Updated dependencies [7a0036e]
- Updated dependencies [7a0036e]
  - @bobbykim/manguito-cms-core@0.4.0
  - @bobbykim/manguito-cms-db@0.1.4

## 0.4.1

### Patch Changes

- 8815030: Read responses now project nested rows — paragraph children, resolved reference and junction targets — to field labels rather than storage column names, and `?sort_by=` validates a label then orders by its column. GraphQL's `sortBy` gets the same treatment: its sort enum's `title` value is a field label, not a column, so it is now mapped to the storage column before the query builds its `ORDER BY`. No behavior changes for any schema the parser currently produces, since labels and columns are identical there.

  One new startup check: paragraph types now get field key maps too, so a paragraph type whose field label collides with another of its own columns refuses to boot. Unreachable today, since that requires two same-named fields on one type, which the parser already rejects. Those maps also reach GraphQL, so a programmatic field on a paragraph type is handed a label-keyed record like one on a content type.

## 0.4.0

### Minor Changes

- 0c33ab7: Make the `api.prefix` config option actually route. It has been documented as functional (`docs/configuration.md`) but was inert: every public route registrator hardcoded its `/api/...` path string, so setting `prefix: '/content-api'` changed nothing and the routes stayed on `/api`.

  Public route paths are now built in one module (`packages/api/src/paths.ts`) instead of being written out at each registration site, and both places that default the prefix — `createCmsApp` and `createAPIAdapter` — normalize through the same `normalizePrefix`, which adds the leading slash, strips trailing ones, and falls back to `/api` for an empty value. This is also where a later schema-version segment gets inserted, which is why it moved.

  **This is a breaking change for any deployment that already sets a custom `api.prefix`.** Those routes are served from `/api/*` today, and after this upgrade they move to the configured prefix — so consumers still calling `/api/*` will get a 404. Before upgrading, either update those consumers to the configured prefix, or remove `api.prefix` from the config to stay on the default `/api`. Every public route moves together — content, taxonomy, media and `openapi.json`. Deployments that never set the option are unaffected, and two surfaces are not prefixed at all and do not move: the admin API (`/admin/api/*`) and the GraphQL endpoint (`POST /graphql`).

  Also groundwork, with no behavior change today: every top-level read and write path in the api package now converts between a field's public label and its Postgres storage column at two explicit boundaries rather than assuming the two are identical (they are, for every schema the parser currently produces). See ADR api/0011.

## 0.3.3

### Patch Changes

- ba64bc8: Stop the api test suite printing lines that look like failures on a passing run. The masked-resolver-failure test threw a fake `connect ECONNREFUSED …:5432`, which Yoga logs (correctly — masked faults should be logged), so a green run appeared to contain a dead test database. The schema-collision test likewise let `✗ GraphQL schema failed to initialize` through to stderr.

  The fake failure now uses an obviously synthetic message, and the collision diagnostic is captured and asserted instead of printed — so the suite still proves the operator gets told which two schemas collided, without the warning reading as a broken run. No production behaviour changes.

## 0.3.2

### Patch Changes

- 15e20be: Fix query-limit rejections being reported to clients as internal server errors. A query exceeding `maxDepth` or `maxComplexity` came back as `INTERNAL_SERVER_ERROR: Unexpected error.` with no hint that the query was too large, and was logged server-side at error level — so a public, unauthenticated endpoint let any caller write error-level noise into the logs.

  Yoga classifies an error as safe to show a client with `error instanceof GraphQLError`, and that check is realm-sensitive: GraphQL Armor is CommonJS and throws a `GraphQLError` built from graphql's CJS entry, while Yoga is ESM and compares against the class from graphql's ESM entry. Same version, two classes, so the check failed and a client-side validation error was treated as a server fault. The module now identifies client-safe errors by name — walking the `originalError` chain the same way, which is what envelop's own masking does — and delegates everything else to Yoga's masking untouched, dev-mode detail included. Limit rejections now read `Query depth limit of N exceeded, found M.`

  A resolver failure is still masked; the tests now assert the rejection's message and code rather than merely that some error came back, which is what allowed this to pass unnoticed.

## 0.3.1

### Patch Changes

- ffad479: Fix three write/read paths that failed after the GraphQL release.

  **Singleton content types could not be saved.** The admin form saves an `only_one` type with `PUT /admin/api/content/{type}` — it has no id in its route, so the `/:id` PATCH cannot address it — but no `PUT` route was ever registered, so every save 404'd. The route now exists as an upsert: it creates the row on first save and updates it thereafter, gated on `content:edit` plus `content:create` when it actually creates. POST, PATCH and PUT now share the same create/update code paths so the three verbs cannot drift apart.

  **Media fields errored in GraphQL.** GraphQL read through the public REST repositories, which resolve relations eagerly — and because a media field's foreign-key column has the same name as the field, that eager pass overwrote the media id with the resolved media object. The dataloader then handed that object to `WHERE id IN (...)`, producing a Postgres `invalid input syntax for type uuid` error and a `null` field. GraphQL now reads through repositories that do not resolve relations eagerly, leaving its own per-field dataloaders to resolve them — which also stops every query from paying to resolve relations the client never selected. Media now resolves at the top level and inside paragraphs.

  **Nested paragraphs were silently dropped.** A paragraph field on a paragraph type ([ADR core/0005](https://github.com/bobbykim89/manguito-cms/blob/master/docs/adr/core/0005-paragraph-nesting-one-level.md) allows exactly one level) has no column on its parent's table, so writes skipped it entirely and the admin edit read never descended into it — items added in the admin vanished on save. Nested rows are now persisted against their parent paragraph row, returned by the admin edit read, replaced on update, and removed when their parent paragraph or content item is deleted, with their media counted in reference tracking.

## 0.3.0

### Minor Changes

- cf9e77a: Add an opt-in GraphQL public API: a query-only surface generated from the schema registry and served at `POST /graphql`, alongside (not replacing) the REST API.

  Enable it in `manguito.config.ts`:

  ```ts
  api: createAPIAdapter({
    graphql: { enabled: true },
    // maxDepth: 8, maxComplexity: 1000, graphiql/introspection: dev-only
  });
  ```

  Each content type gets a collection query and a single-item query — `blogPosts(page, perPage, sortBy, sortOrder, filter)` returning `{ data, meta }`, and `blogPost(slug)`; `only_one` types expose a singular query, and taxonomy types get `categories(...)` / `category(id)`. Pagination, sorting, filtering and error codes mirror the REST contract, so the two surfaces stay consistent. GraphQL types are PascalCase and fields camelCase (`created_at` → `createdAt`), while enum _values_ are never translated — an enum becomes a real GraphQL enum when every value is a valid identifier, otherwise the field is exposed as `String`.

  Relations resolve as nested fields to arbitrary depth, batched per request through a DataLoader over the existing relation queries, so a nested selection does not produce N+1 queries. Programmatic fields resolve lazily and only when selected. Reads go through the same published-only repositories the public REST routes use, so drafts are never reachable.

  Because a public GraphQL endpoint can be abused in ways fixed REST routes cannot, query-cost limits ship on by default (depth, cost, alias, directive and token caps via GraphQL Armor), the endpoint reuses the existing list-endpoint rate limiter, and introspection plus the GraphiQL explorer default to development only. Enabling GraphiQL also relaxes the Content-Security-Policy for the `/graphql` path alone so the explorer can load; every other route keeps the strict policy.

  The module is isolated behind the `@bobbykim/manguito-cms-api/graphql` subpath export and loaded dynamically, so `graphql`/`graphql-yoga` are not pulled in unless the feature is enabled. `core` gains one additive optional field (`APIAdapter.graphql`) plus the `GraphQLModuleConfig` / `ResolvedGraphQLConfig` types; the CLI threads the option through `dev` and `build` and routes `/graphql` to the API in the dev server. Existing configs are unaffected — with no `graphql` option, nothing mounts and no dependency loads. The admin panel is unchanged and remains REST-only. See `docs/v2/graphql-module.md`.

### Patch Changes

- cf9e77a: Fix unpublished content being reachable through relations on the public API. A published item that referenced a draft exposed that draft's full record when the relation was expanded — via `?include=` on the public REST routes, and at any depth of a GraphQL nested selection. The published-only guarantee held for the items a request asked for directly, but not for the relation targets it reached through them.

  Relation resolution now takes an opt-in `publishedOnly` flag, and every public caller passes it: `reference` and `junction` target lookups add `AND published = true`, so a draft target resolves to `null` for a single reference and is omitted from a multi-value relation. The filtering happens in the shared resolver, so both public surfaces inherit it rather than each re-implementing the check.

  This is a behavior change for the public REST API: responses that previously embedded a draft through `?include=` now return `null` or omit it from the list. Admin API reads are unaffected and continue to resolve relations without the filter, so editors still see drafts in the admin panel.

- Updated dependencies [cf9e77a]
  - @bobbykim/manguito-cms-core@0.3.0
  - @bobbykim/manguito-cms-db@0.1.3

## 0.2.0

### Minor Changes

- bec08d5: Add programmatic fields: schema fields whose value is computed at read time by a TypeScript resolver, with no database column.

  Declare a field with `"type": "programmatic"` and bind a resolver in `src/programmatic/` via `programmaticField({ schema, field }, (ctx) => ...)`. Resolvers read same-record data through `ctx.get()` / `ctx.record` and run when an item is read through the public API. Options include opt-in per-field TTL caching (`cache.ttl`), list-endpoint opt-in (`on_list`), a static `fallback`, and a per-resolver `timeout`; a failing or timed-out resolver degrades to its fallback at HTTP 200 rather than failing the response. Bindings are validated at startup, and the field renders as a read-only placeholder in the admin. Supported on content and taxonomy types. See `docs/programmatic-fields.md`.

### Patch Changes

- Updated dependencies [bec08d5]
  - @bobbykim/manguito-cms-core@0.2.0
  - @bobbykim/manguito-cms-db@0.1.2

## 0.1.1

### Patch Changes

- 47e5bd6: Fix `npx @bobbykim/manguito-cms-cli` failing with "Cannot find module 'typescript'". The CLI uses `tsup`/`vite` at runtime to build user projects, but `typescript` (required by `tsup`) was only a devDependency, so it was missing from installs. `typescript` is now a runtime dependency, and the duplicated `tsup` devDependency was removed.

  Fix `manguito init` generating an invalid `manguito.config.ts`. The chosen storage adapter was interpolated as a bare word (`storage: local,` — an undefined identifier) instead of a factory call. The scaffolder now emits the correct `createLocalAdapter()` / `createS3Adapter()` / `createCloudinaryAdapter()` call, imports only the chosen adapter, and writes the matching storage variables into `.env.example`.

  Scaffolded projects now include `@types/node` and set `types: ["node"]` in `tsconfig.json`, so `manguito.config.ts` (which reads `process.env`) typechecks cleanly out of the box.

  Also add `homepage`, `repository`, `license` (MIT), and `author` metadata to all packages.

- Updated dependencies [47e5bd6]
  - @bobbykim/manguito-cms-core@0.1.1
  - @bobbykim/manguito-cms-db@0.1.1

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
  - @bobbykim/manguito-cms-db@0.1.0
