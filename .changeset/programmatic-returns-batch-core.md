---
'@bobbykim/manguito-cms-core': minor
---

`programmaticField` accepts `returns` (a zod schema) and `batch` options, and core re-exports `z`.

`ProgrammaticFieldDefinition.resolve` is now optional, because a batch-only field has no per-item resolver. Code that calls `def.resolve(...)` directly must handle `undefined`.
