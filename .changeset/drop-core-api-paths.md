---
'@bobbykim/manguito-cms-core': minor
---

Drop `api.collection_path` and `api.item_path` from the parsed schema (#101). The paths they held matched none of the routes the api serves, and nothing read them. A parsed taxonomy no longer has an `api` key, and the `TaxonomyApiMeta` type is gone; a content type's `api` keeps `default_base_path` and `http_methods`.

**Breaking:** code that read either field from a parsed schema or the schema registry gets `undefined`. Build paths from the api's routes instead: a content type is served at `<prefix>/<default_base_path>`, with `/:slug` for each item of a collection, and a taxonomy at `<prefix>/taxonomy/<machine name>` (for example `/api/taxonomy/taxonomy--tag`), with `/:id` for each term.
