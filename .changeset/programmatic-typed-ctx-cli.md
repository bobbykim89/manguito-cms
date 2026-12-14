---
'@bobbykim/manguito-cms-cli': minor
---

Typed `ctx` for programmatic resolvers. `manguito types` generates `src/manguito-env.d.ts` from your schema, and `manguito dev` writes and refreshes it as the schema changes. `manguito validate` fails when the file is stale and warns when it is missing. `manguito types` and `manguito validate` warn when `tsconfig.json` (or a tsconfig it references) does not load the file. The first generation can surface type errors in existing resolvers that were previously untyped. `dev` and `build` skip declaration files (`.d.ts`) when collecting resolvers from `programmatic.dir`, so the generated file can sit beside them.
