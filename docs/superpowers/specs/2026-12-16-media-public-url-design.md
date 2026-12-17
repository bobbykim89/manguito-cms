# Media public URL setting — design

**Status:** Draft, 2026-12-16 (builder check done)
**Issue context:** #166 (closed as accepted: media files stay public by design). This is the follow-up the closing comment names.

## Intent

Writers paste direct file addresses (a PDF, an image) into content, so media files must stay publicly reachable at stable addresses. What the maintainer wants to control is *which* address the CMS hands out: a domain they own, such as a CloudFront distribution in front of a private S3 bucket, instead of the storage provider's own address (`https://<bucket>.s3.<region>.amazonaws.com/...`, `https://res.cloudinary.com/<cloud>/...`).

Today the CMS cannot do that. Each adapter's `getUrl` hard-codes the provider address, and the media row stores the full address at upload time, so even a changed `getUrl` would only reach new uploads.

## Goals

- Each storage adapter takes an optional `public_url`. When it is set, every media address the API returns uses it.
- Changing or adding `public_url` later changes the address of **every** media item on the next read, including items uploaded before this change. No data migration and no re-upload.
- Deleting a media item finds its storage key without unpacking the address, so a `public_url` with a path (`https://cdn.example.com/assets`) still deletes the right file.

## Non-goals

- Setting up CloudFront, bucket policies or Cloudinary custom domains. That is infrastructure; the docs say what the CMS expects of it.
- Rewriting addresses writers already pasted into rich text or text fields. Those are content; they keep whatever address was pasted.
- Signed or expiring URLs, private-until-publish storage (#166, closed).
- The public `GET /api/media` list exposing draft-only and unused media. A separate question, not decided here.
- Changing the upload path. Presigned uploads still go straight to the provider (`getUploadOrigins` and the CSP `connect-src` it feeds stay as they are).

## Anti-goals

- An API response shape change. `MediaItem` keeps exactly its fields; the stored key is never returned.
- A media address that is wrong because the row and the setting disagree in a way the maintainer cannot fix by config. When the CMS cannot rebuild an address, it returns the stored one, which is what it does today.

## Approaches

| | What | Trade-off |
|---|---|---|
| A | `public_url` only changes `getUrl`; rows keep the address saved at upload | Small, no DB change. Old items keep the provider address indefinitely, and a changed domain leaves a mix. Delete has to strip `public_url` to find keys. |
| **B (chosen)** | Save the storage key on the row and build the address on every read from the current adapter | Medium: one new column, two read sites, an adapter method to recover keys of old rows. Changing the domain updates every item at once. |

The maintainer chose B: "change the domain later and everything follows" is the point of the setting.

## Design

### 1. `public_url` on each adapter (api)

`S3AdapterOptions`, `CloudinaryAdapterOptions` and `LocalAdapterOptions` gain `public_url?: string`. `getUrl(key)` becomes:

| Adapter | Without `public_url` (unchanged) | With `public_url` |
|---|---|---|
| S3 | `https://<bucket>.s3.<region>.amazonaws.com/<key>` | `<public_url>/<key>` |
| Cloudinary | `https://res.cloudinary.com/<cloud_name>/<resource_type>/upload/<key>` | `<public_url>/<resource_type>/upload/<key>` (the custom-domain form, which has no cloud name) |
| Local | `http://localhost:3000/uploads/<key>` | `<public_url>/uploads/<key>` |

`<key>` is the full storage key, including the S3 `prefix` or Cloudinary `folder` the adapter put in it. A CloudFront origin therefore points at the bucket root.

For the local adapter, `public_url` is the address of the server itself (`https://cms.example.com`), and the adapter appends `/uploads`. The generated server serves local files only under `/uploads/` (`packages/cli/src/codegen/server-entries.ts`), so any other path would 404.

**Validation (fatal setup error, thrown by the factory, per ADR 0001):**
- `public_url` must parse with `new URL`, have protocol `http:` or `https:`, and have no query string and no fragment.
- One trailing slash is dropped, so `https://cdn.example.com/` and `https://cdn.example.com` behave the same.
- The message names the factory and the value, and suggests the fix. For example: `createS3Adapter: public_url must be an absolute http(s) URL without a query or fragment, such as https://cdn.example.com — got 'cdn.example.com'`. Because the message suggests a fix, a test proves the suggested form is accepted (AGENTS.md).

### 2. Recovering keys of rows saved before this change (core + api)

`StorageAdapter` (core `config/types.ts`) gains an optional method:

```ts
/** The storage key inside an address this adapter's getUrl produced without
 *  public_url, or null when the address is not in that form. */
keyFromUrl?(url: string): string | null
```

Each built-in adapter implements it by reversing **its default address** (the left column of the table above), and only for its own bucket, region or cloud name. It also reverses **its current `public_url` form** when one is set (the right column), so a row that lost its `storage_key` — for example to an older CLI's migrate, see section 3 — still resolves while `public_url` is unchanged:

- S3: the host is exactly `<bucket>.s3.<region>.amazonaws.com`. The key is the path without its leading slash.
- Cloudinary: the host is `res.cloudinary.com`, and the path starts with `/<cloud_name>/<resource_type>/upload/`. The key is what follows.
- Local: the address starts with `http://localhost:3000/uploads/`. The key is what follows.
- With `public_url` set: the address starts with `<public_url>/` (S3), `<public_url>/<resource_type>/upload/` (Cloudinary) or `<public_url>/uploads/` (local). The key is what follows.
- Anything else returns `null`: another bucket, an address the maintainer edited, or a provider the project has since left.

Rows saved before this change only ever hold default-form addresses, because `public_url` did not exist yet.

### 3. The `storage_key` column (db)

The generated `media` system table gains a nullable column, defined in `SYSTEM_TABLES_SECTION` in `packages/db/src/codegen/index.ts`:

```ts
storage_key: s.varchar('storage_key', { length: 1024 }),
```

- Nullable, because rows uploaded before the upgrade have none, and nothing backfills them. The read path recovers their key instead (section 4).
- Named `storage_key`, not `key`, so it reads plainly beside `url` and needs no thought about SQL keywords.
- `url` stays `NOT NULL` and keeps being written at upload with `storage.getUrl(key)`. A rolled-back API that only knows `url` keeps serving working addresses.

**Rollback (accepted and documented).** An older API reads media with `SELECT *` and copies the row into its responses, so after a rollback its media responses carry `storage_key`. That's not a secret: the key is the path part of the file's own public address. An older CLI's `manguito migrate` would drop the column, because the generated table it knows has none (the #142 mechanism). The affected rows then fall back to `keyFromUrl`, which recovers their keys as long as `public_url` is unchanged (section 2). The ADR records both.

Projects pick up the column with `manguito migrate`, as with #142's column drop. Adding a nullable column asks no confirmation. Until a project migrates, the upgraded API's media insert fails because the column doesn't exist. The changeset's upgrade note says to run `manguito migrate` after upgrading.

### 4. Building the address on read (api)

A new module, `packages/api/src/media-url.ts`, exports one factory:

```ts
export function createMediaUrlResolver(storage: StorageAdapter): {
  /** The storage key for a media row: storage_key when set, else keyFromUrl(url). */
  keyOf(row: { url: string; storage_key?: string | null }): string | null
  /** The row as the API returns it: url rebuilt from keyOf, storage_key removed. */
  present<T extends { url: string; storage_key?: string | null }>(row: T): Omit<T, 'storage_key'>
}
```

`present` sets `url` to `storage.getUrl(key)` when `keyOf` gives a key. Otherwise it keeps the stored `url`. In every case it removes `storage_key`.

Media rows reach responses through exactly two SQL sites. Grep `FROM "media"` / `FROM ${TABLE}` under `packages/api/src`, excluding tests, to confirm:

- `createMediaRepository` (`repositories/media.ts`): `findMany`, `findOne`, and the rows `create` and `update` return. It gains a `storage: StorageAdapter` parameter and passes every returned row through `present`. `create` writes `storage_key`. `CreateMediaInput` (core `types.ts`) gains `storage_key?: string`.
- The media branch of `resolveRelationField` (`relations.ts`). It gains a **required** parameter carrying the resolver, so the type checker finds every caller. Today it has three (grep `resolveRelationField(` excluding tests):
  - `createDrizzleContentRepository` (`repositories/content.ts`), twice. It takes the resolver through its options. Of the three `createDrizzleContentRepository` calls in `app.ts`, only the public `makeRepo` passes `relations` and so resolves media; it passes the resolver. The admin repositories and `makeGraphqlRepo` resolve no media.
  - `createRelationLoaders` (`graphql/dataloaders.ts`), which is **GraphQL's media path.** GraphQL never gets media from `repos`. `Media` fields, and programmatic records (`buildProgrammaticRecord` in `graphql/resolvers.ts`, through `ctx.loaders.load`), resolve through these loaders, which `createGraphQLHandler`'s `context` factory builds. `createRelationLoaders` gains the resolver as a parameter.

`createGraphQLHandler` (public, `./graphql` subpath) gains a required `storage: StorageAdapter` parameter and builds the resolver itself. This mirrors #165, where the handler builds what it needs rather than trusting an optional input. A direct caller who left out an optional one would silently serve provider addresses over GraphQL and `public_url` addresses over REST. `app.ts` passes the same `storage` the media routes use. This changes a public function's signature. The api changeset says so in its upgrade note and stays minor, per the 0.x precedent #165 set.

A test proves REST and GraphQL return the same `public_url` address for the same media field.

### 5. Upload and delete (api, `routes/admin/media.ts`)

- **Upload.** Both paths that create a media row, `handleDirectUpload` and the presigned-upload confirm, pass `storage_key: <the key>` alongside `url: storage.getUrl(<the key>)`.
- **Delete.** The key comes from `resolver.keyOf(item)`. The route needs the raw row, `storage_key` included, before `present` strips it, so the repository has to expose it; the builder decides how (for example, a `findKey(id)` on the repository, or reading it before presenting). The pathname-unpacking block and its comment go away. When `keyOf` returns `null`, the row is deleted and no file is removed. That gets logged, as the existing `console.error` for a failed storage delete is, so the message names the address.
- `createLocalAdapter`'s `delete` and `stat` strip an `uploads/` prefix only because of that pathname unpacking. Once keys come from `storage_key` or `keyFromUrl`, nothing passes such a key. The builder checks for other callers before removing the strip.

### 6. Docs and records

- `docs/configuration.md`: add `public_url` to the adapters table and the per-adapter sections. Add a short "Serving media from your own domain" subsection: what `public_url` does, that `<key>` includes the prefix, the CloudFront shape (origin at the bucket root, bucket private, Origin Access Control), that existing items follow automatically, and that pasted links don't.
- A new ADR, `docs/adr/api/0016-media-url-built-on-read.md`: the media address is derived from `storage_key` and the current adapter on every read; the stored `url` is a fallback and a rollback aid.
- Changesets:
  - core minor: `StorageAdapter.keyFromUrl`, `CreateMediaInput.storage_key`;
  - db minor: the new column, with the upgrade note "run `manguito migrate`";
  - api minor: `public_url`, addresses built on read, delete by key, with the same upgrade note.

## Decided calls (mine, for review)

- **No adapter-type column.** A project that switches providers (say Cloudinary to S3) has to move its files anyway. If it keeps the keys, addresses follow automatically. If it doesn't, those files' addresses break, as they would today once the old account is gone. Old rows without `storage_key` whose address belongs to the old provider get `null` from `keyFromUrl` and keep their stored address.
- **No backfill of `storage_key`.** Keys are recovered on read. A one-off backfill command can come later if reading costs ever matter. `keyFromUrl` is a string parse, so they shouldn't.
- **Local adapter included.** It's three lines. It also fixes the hard-coded `localhost:3000` for anyone serving on another host or port.
- **`createGraphQLHandler` takes `storage` as a required parameter** (section 4), a public signature change, minor per #165's precedent.
- **Local `public_url` is the server's address; the adapter appends `/uploads`** (section 1).
- **`keyFromUrl` also reverses the current `public_url` form** (section 2), so losing `storage_key` to a rollback is recoverable.
- **A rolled-back API returning `storage_key` is accepted** (section 3): the key is already public in the file's address.
- **`keyFromUrl` optional on the interface.** The `type` union already limits adapters to the three built-ins, but test doubles implement `StorageAdapter`. Without it, old rows keep their stored address and their delete removes no file.

## Left to the builder

- How the delete route gets the raw `storage_key` (section 5).
- Whether `present` runs inside the repository's `withCounts` or beside it.
- Test layout. Mutations that must turn tests red:
  - `getUrl` ignoring `public_url`;
  - `present` returning the stored `url` when a key exists;
  - `present` leaking `storage_key`;
  - `keyFromUrl` accepting another bucket's or cloud's address;
  - delete unpacking the address instead of using `storage_key` (with a `public_url` that has a path);
  - the `relations.ts` media branch skipping `present`, on the REST path or the GraphQL loader path (`createRelationLoaders`);
  - `create` not writing `storage_key`.
