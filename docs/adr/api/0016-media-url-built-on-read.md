---
status: accepted
---

# Media addresses are built from the storage key when media is read

A media item's `url` is built from its storage key and the configured storage adapter every time media is read. The adapter's optional `public_url` (a CDN or custom domain) therefore reaches every item at once, including items uploaded before it was set. Design: [media public URL setting](../../superpowers/specs/2026-12-16-media-public-url-design.md). Context: #166, closed as accepted. Media files stay public by design, because writers paste their addresses into content, and the remaining question was which address the CMS hands out.

**What is stored.** The generated `media` table has a nullable `storage_key` column. Uploads write it together with `url`, which stays `NOT NULL` and holds the address at upload time. Rows uploaded before the column existed have no key.

**Where the address is built.** `createMediaUrlResolver` (`media-url.ts`) turns a stored row into its response form:

- the key is `storage_key` when it is set, or otherwise the key inside the stored `url`, which the adapter's `keyFromUrl` reverses from its default form or its current `public_url` form;
- `url` becomes `storage.getUrl(key)`;
- when no key can be found, the stored `url` is returned unchanged;
- `storage_key` is never returned.

Both SQL sites that read media go through it:

- the media repository;
- the media branch of `resolveRelationField`, which REST content reads and GraphQL's relation loaders share.

`createGraphQLHandler` takes the storage adapter as a required argument, so REST and GraphQL can't hand out different addresses for the same file. Deleting media removes the file by the same key, never by taking its address apart.

## Considered Options

- **Apply `public_url` only to new uploads.** Rejected. Items uploaded earlier would keep the provider's address for good, and changing the domain later would leave a mix of addresses. Delete would also have to strip each historical base from addresses to find keys.
- **Backfill `storage_key` for old rows in a migration.** Rejected. Migrations here are generated from the schema, and reversing an address is a cheap string match at read time. A one-off backfill command can come later if it is ever needed.
- **Record which provider each file came from.** Rejected. Switching providers means moving the files anyway. Files moved under the same keys follow automatically, and a keyless old row whose address belongs to the old provider keeps that address, because `keyFromUrl` gives no key for it.

## Consequences

- Setting or changing `public_url` needs no data migration and no re-upload. Addresses already pasted into content are content, and do not change.
- A project must run `manguito migrate` after upgrading. Until it does, media uploads and deletes fail because the `storage_key` column does not exist. A failed delete removes nothing.
- Rolling the API back is safe for addresses, because `url` is still written at upload. An older API reads media with `SELECT *` and spreads the row into its responses, so its media responses carry `storage_key`. That is not a secret: the key is the path part of the file's own public address.
- An older CLI's `manguito migrate` would drop `storage_key`, because the generated table it knows has no such column (the #142 mechanism). The affected rows then fall back to `keyFromUrl`, which recovers their keys while `public_url` is unchanged.
- A row whose key cannot be found is deleted without removing its file. The api logs the stored address, so the file can be cleaned up by hand.
