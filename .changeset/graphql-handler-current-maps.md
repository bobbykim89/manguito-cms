---
'@bobbykim/manguito-cms-api': minor
---

`createGraphQLHandler` builds the working schema's field-key maps from its `registry` itself. Called directly with a version projection, it used to hand programmatic resolvers that version's field names unless the caller also passed `currentFieldKeyMaps`; resolvers now always read the working schema's names, as they do under `createCmsApp` (#165).

**Upgrade note:** the `currentFieldKeyMaps` option of `createGraphQLHandler`'s `versioning` argument is removed. A direct caller that passes it gets a TypeScript error until that property is deleted; nothing else changes. `createCmsApp` users are unaffected.
