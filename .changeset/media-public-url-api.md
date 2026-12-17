---
'@bobbykim/manguito-cms-api': minor
---

Storage adapters take an optional `public_url`, so media can be served from a domain you own, such as a CloudFront distribution in front of a private S3 bucket, instead of the provider's own address:

- S3: `<public_url>/<key>`
- Cloudinary: `<public_url>/<type>/upload/<key>`
- Local: `<public_url>/uploads/<key>`

An invalid `public_url` stops the app at startup, with an error naming the adapter.

Media addresses are now built from each file's storage key whenever media is read: in the media routes, in content that embeds media, and in GraphQL. Setting or changing `public_url` therefore moves every media item at once, including files uploaded before this release, whose keys are recovered from their stored addresses. Uploads save the key in the new `media.storage_key` column. Deleting media removes its file by that key, so a `public_url` with a path still deletes the right file. Media responses never include the key.

**Upgrade notes:**

- Run `manguito migrate` after upgrading. It adds `media.storage_key`. Until it runs, media uploads and deletes fail; a failed delete removes nothing.
- `createGraphQLHandler` takes a new required `storage` argument after `db`, so GraphQL builds the same media addresses as REST. `createCmsApp` users are unaffected.
- The local adapter's `delete` and `stat` no longer strip a leading `uploads/` from the key they're given.
