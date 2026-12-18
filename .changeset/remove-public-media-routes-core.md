---
'@bobbykim/manguito-cms-core': minor
---

`MediaValue`, the type programmatic resolvers read media fields as, no longer has `reference_count`. It matches the media object public reads embed, which no longer carries the count. A resolver that reads `.reference_count` now gets a type error; at runtime the value was never present over GraphQL, and is now absent everywhere.
