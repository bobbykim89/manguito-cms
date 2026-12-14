---
'@bobbykim/manguito-cms-core': minor
---

`programmaticField` types `ctx` from the schemas. Core exports an empty `ManguitoSchemas` interface that a generated declaration file augments with each schema's record, programmatic field names and matchable field names. Once it has entries, `schema` must be a known schema, `field` one of its programmatic fields, `ctx.get(name)` returns that field's type, and `batch.fetch`, `batch.map` and `batch.match.field` are typed the same way. While the interface is empty, every type is unchanged, except that `programmaticField`'s type parameters are now `<N, S>`: a call with explicit type arguments, such as `programmaticField<typeof schema>(…)`, no longer compiles. Drop the type arguments; inference covers them.

`ResolverContext`, `BatchRecord` and `Resolver` take an optional record type parameter, and `BatchOptions` and `ProgrammaticFieldOptions` an optional schema name; their defaults are the previous types.

New exports: `ManguitoSchemas`, `MediaValue` (a resolved media field as a resolver reads it, matching the public API's media object) and `matchableFieldNames` (the field names a batch `match.field` may name).
