---
'@bobbykim/manguito-cms-api': minor
'@bobbykim/manguito-cms-cli': patch
---

The api serves real OpenAPI documents. `GET /api/openapi.json` describes every public route, and `GET /admin/api/openapi.json` describes the admin routes the signed-in user's role may call, with request bodies and response schemas built from the schema registry. Each document is built on its first request and cached for the life of the app. **Breaking:** the `@bobbykim/manguito-cms-api/codegen` export (`generateRoutes`, `generateContentSchema`, `fieldToZodSchema`) is removed; the served documents replace it.

`manguito build` and `manguito dev` no longer generate `routes.ts`, which nothing used. Existing projects can delete their leftover `.manguito/routes.ts` and `dist/generated/routes.ts`; the CLI doesn't remove them.
