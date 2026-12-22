# Manguito CMS

> A self-hosted, developer-first headless CMS where content types are defined as JSON or YAML schemas.

Named after Manguito, a pet bird — and a sibling project to the [Manguito Component Library](https://www.npmjs.com/search?q=%40bobbykim%2Fmanguito).

---

## Table of Contents

- [Why Manguito?](#why-manguito)
- [Approach](#approach)
- [Core Principles](#core-principles)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Defining Content](#defining-content)
- [GraphQL API](#graphql-api)
- [Schema Versioning](#schema-versioning)
- [CLI Reference](#cli-reference)
- [Deployment](#deployment)
- [Auth & Users](#auth--users)
- [Feature Scope](#feature-scope)
- [Architecture Overview](#architecture-overview)
- [Packages](#packages)
- [Phases](#phases)
- [Repository Structure](#repository-structure)
- [Contributing](#contributing)

---

## Why Manguito?

Manguito CMS is a **code-first, self-hosted headless CMS** for developers who want their content model to live in their codebase rather than behind a GUI.

- **Code-first content management.** Content types are plain JSON or YAML files you can version, review, and diff like any other source. The schema is the single source of truth — the database tables, REST API, and admin panel are all generated from it.
- **Serverless-friendly.** Schemas compile to static artifacts at build time, so there's no schema parsing on cold starts. It's built for the burst-at-build, quiet-at-runtime traffic of static-site and JAMstack projects, with a traditional server option when you want one.
- **Minimal and lightweight.** A working CMS runs from a few lines of configuration. The core stays small and dependency-light; advanced features are opt-in rather than bundled in by default.

It's aimed at the space between GUI-driven legacy systems and subscription SaaS platforms: a self-hosted option with a clean, versionable, developer-owned workflow.

---

## Approach

Manguito CMS treats the **schema definition as the single source of truth**. Developers define content types as plain JSON or YAML files. Everything else — the database tables, the REST API, the admin panel forms — is derived automatically from those definitions.

```json
{
  "name": "content--blog_post",
  "label": "Blog Post",
  "type": "content-type",
  "default_base_path": "posts",
  "only_one": false,
  "fields": [
    { "tab": { "name": "content", "label": "Content", "fields": [
      { "name": "blog_title", "label": "Title", "type": "text/plain", "required": true },
      { "name": "blog_body", "label": "Body", "type": "text/rich", "required": true }
    ] } }
  ]
}
```

From this file the system produces:

- A validated Postgres table with correct column types
- REST API endpoints for CRUD operations
- An admin panel form with the correct inputs, validations, and relation pickers

**Getting started is a single command:**

```bash
npm create @bobbykim/manguito my-app
```

```
  Welcome to Manguito CMS

  ? Database adapter     › Postgres
  ? Storage adapter      › Local (dev only) / S3 / Cloudinary
  ? Deployment target    › Node / AWS Lambda / Vercel

  Creating project in ./my-app...
  ✓ Scaffolded project structure
  ✓ Generated manguito.config.ts
  ✓ Created example schemas
  ✓ Installed dependencies

  Done! Next steps:
    cd my-app
    cp .env.example .env
    pnpm dev
```

The user configures the CMS once in `manguito.config.ts` and the CLI handles the rest:

```ts
// manguito.config.ts
import { defineConfig } from '@bobbykim/manguito-cms-core'
import { createPostgresAdapter } from '@bobbykim/manguito-cms-db'
import { createS3Adapter } from '@bobbykim/manguito-cms-api/storage'
import { createServer, createAPIAdapter } from '@bobbykim/manguito-cms-api'
import { createAdminAdapter } from '@bobbykim/manguito-cms-admin'

export default defineConfig({
  name: 'my-cms',
  schema: { base_path: './schemas' },
  db: createPostgresAdapter(),
  migrations: { table: '__manguito_migrations', folder: './migrations' },
  storage: createS3Adapter({
    bucket: process.env['STORAGE_S3_BUCKET']!,
    region: process.env['STORAGE_S3_REGION']!,
  }),
  server: createServer({ cors: { origin: process.env['ALLOWED_ORIGIN'] ?? '*' } }),
  api: createAPIAdapter({ prefix: '/api' }),
  admin: createAdminAdapter({ prefix: '/admin' }),
})
```

```bash
pnpm dev      # start dev server with file watching
pnpm build    # codegen + compile → dist/
pnpm start    # run compiled output (production)
```

---

## Core Principles

**Schema-first.** The JSON/YAML schema file is the canonical definition of a content type. The DB, API, and UI are all derived from it — never the other way around.

**Layer isolation.** The parser knows nothing about the database. The DB module knows nothing about HTTP. The API knows nothing about Vue components. Each layer only communicates with the one directly below it.

**Build-time codegen, not runtime parsing.** In production, schemas are compiled to static TypeScript artifacts at build time. The runtime imports pre-generated code — no schema parsing on cold starts, no per-request overhead.

**Serverless-first.** Designed for the burst-at-build, quiet-at-runtime traffic patterns of SSG projects, with a traditional Node server option available.

**Minimal by default, extensible by design.** A working CMS should be runnable with a few lines of configuration. Advanced features (custom roles, webhooks, multi-language) are addable without touching the core.

---

## Quick Start

```bash
npm create @bobbykim/manguito my-app
cd my-app
cp .env.example .env      # fill in DB_URL and AUTH_SECRET
pnpm install
pnpm dev                  # first run auto-migrates, seeds system roles,
                           # and prompts you to create the first admin account
```

Prefer to set up without the dev server (e.g. for production)? Run `pnpm migrate` to create tables and seed roles, then `pnpm exec manguito createsuperuser` to create the admin.

---

## Configuration

Everything lives in a single `manguito.config.ts`, built with `defineConfig`. The config is a set of blocks: `db`, `storage`, `server`, `api`, and `admin` are required (each built from a factory adapter — see the example above); `name`, `schema`, and `migrations` are optional. Most values fall back to environment variables at runtime.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DB_URL` | yes | — | Postgres connection string (`postgres://…`) |
| `AUTH_SECRET` | yes | — | JWT signing secret (required by any token sign/verify path, all environments) |
| `PORT` | no | `3000` | Node server port |
| `NODE_ENV` | no | `development` | Env mode; local storage adapter only warns (does not fail) in `production` |
| `ALLOWED_ORIGIN` | no | `*` | CORS allowed origin |
| `CLOUDINARY_CLOUD_NAME` | if Cloudinary | — | Cloudinary cloud name |
| `CLOUDINARY_API_KEY` | if Cloudinary | — | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | if Cloudinary | — | Cloudinary API secret |
| `SEEDER_DB_URL` | no | — | Separate DB URL for seeding, if used |

→ See [docs/configuration.md](docs/configuration.md) for the full reference.

---

## Defining Content

Content types live under `schemas/content-types/` as JSON or YAML. Fields are grouped into `tab` wrappers, and every content-type needs a `default_base_path` (matching a `name` in `routes.json`) and an `only_one` flag (`true` for a singleton, `false` for a collection):

```json
{
  "name": "content--blog_post",
  "label": "Blog Post",
  "type": "content-type",
  "default_base_path": "posts",
  "only_one": false,
  "fields": [
    { "tab": { "name": "content", "label": "Content", "fields": [
      { "name": "blog_title", "label": "Title", "type": "text/plain", "required": true },
      { "name": "blog_body", "label": "Body", "type": "text/rich", "required": true }
    ] } }
  ]
}
```

| Type | Extra options | Notes |
| --- | --- | --- |
| `text/plain` | `limit?`, `pattern?` | Single-line text |
| `text/rich` | — | Rich text |
| `integer` | `min?`, `max?` | Integer value bounds |
| `float` | `min?`, `max?` | Float value bounds |
| `boolean` | — | True/false |
| `date` | — | Date |
| `image` | `max_size?`, `alt?` | Media upload |
| `video` | `max_size?`, `alt?` | Media upload |
| `file` | `max_size?`, `alt?` | Media upload |
| `enum` | `ref?` XOR `values?` | Exactly one of `ref` (standalone enum) or inline `values[]` |
| `paragraph` | `ref`, `rel` (1:1/1:many), `max?` | Embedded paragraph blocks |
| `reference` | `target`, `rel` (1:1/1:many/m:m), `max?` | Reference to content-type/taxonomy-type |
| `programmatic` | — | Value computed at read time by a TypeScript resolver — no column |

Every field also has `name` (snake_case), `label`, and `required`.

Need a value that isn't stored — a constant, something derived from other fields, or a value fetched from an external API? A **`programmatic` field** is computed at read time by a resolver function you write. See [docs/programmatic-fields.md](docs/programmatic-fields.md).

→ See [docs/schema-authoring.md](docs/schema-authoring.md) for the full guide.

---

## GraphQL API

Alongside the REST API, you can enable an **opt-in, query-only GraphQL surface** generated from your schemas — useful when a client wants to pick exactly the fields it needs, or to assemble a page of related content in one round-trip.

```ts
api: createAPIAdapter({
  prefix: '/api',
  graphql: { enabled: true },
}),
```

That mounts `POST /graphql`, with an in-browser explorer on `GET /graphql` during development:

```graphql
query {
  blogPosts(page: 1, perPage: 10, sortBy: createdAt, sortOrder: DESC) {
    data {
      title
      author { name }        # relations resolve to any depth, batched
      hero { url alt }
    }
    meta { total hasNext }
  }
}
```

Only published content is returned, at every level of nesting. Queries are bounded by depth and cost limits that are on by default, and introspection plus the explorer are disabled in production unless you turn them on. Writes stay on the authenticated admin REST API — there are no mutations.

→ See [docs/graphql.md](docs/graphql.md) for the full guide.

---

## Schema Versioning

Rename and remove fields without breaking the consumers already reading your
API. Every project starts as **v1**: its content is served at `/api/v1/...`
as well as `/api/...`. Before a change an existing consumer would notice, freeze the
current shape:

```bash
manguito version:create   # schemas/versions/v1/ — /api/v1 keeps this shape
```

Then rename with a declared `column`, so the data stays where it is:

```json
{ "name": "heading", "column": "title", "label": "Heading", "type": "text/plain", "required": true }
```

`/api/v1/...` keeps serving `title`, the working schema serves `heading`, and
both read the same rows. The same holds on GraphQL at `/graphql/v1`.

Consumers on the unversioned `/api/...` path follow the working schema and see a change as soon as you make it, so move them to a pinned `/api/vN` path before you change a field they use.

→ See [docs/schema-versioning.md](docs/schema-versioning.md) for the full guide.

---

## CLI Reference

| Command | Options | Description |
| --- | --- | --- |
| `manguito dev` | `--env <path>` | Dev server: file watching + auto-migration |
| `manguito build` | `--env <path>` | Codegen + compile to `dist/` |
| `manguito start` | `--env <path>` | Run production server from `dist/` |
| `manguito validate` | `--env <path>` | Parse & validate schemas, config, roles, routes |
| `manguito types` | `--env <path>` | Generate `src/manguito-env.d.ts` from the schemas |
| `manguito version:list` | `--env <path>` | List live API versions and how far each is behind |
| `manguito version:diff` | `--env <path>` | Show what `version:create` would freeze |
| `manguito version:create` | `--env`, `--yes` | Freeze the working schema as the next version |
| `manguito version:retire <version>` | `--env`, `--yes` | Stop serving a version and delete its snapshot |
| `manguito migrate` | `--env`, `--status`, `--dry-run`, `--force` | Apply pending migrations |
| `manguito migrate:status` | `--env <path>` | Show migration state (shorthand for `migrate --status`) |
| `manguito createsuperuser` | `--env <path>` | Create the initial admin user |
| `manguito users:promote` | `--env`, `--email <email>` | Promote a user to admin |
| `manguito users:demote` | `--env`, `--email <email>`, `--role <role>` | Demote an admin to a lower role |

---

## Deployment

Manguito CMS is built serverless-first: `manguito build` compiles schemas to static artifacts so the runtime never parses schemas on a cold start. It targets AWS Lambda and Vercel for serverless deployment, AWS Fargate for a long-running containerized deployment, and a plain Node server for traditional hosting.

- [docs/deployment/lambda.md](docs/deployment/lambda.md)
- [docs/deployment/fargate.md](docs/deployment/fargate.md)
- [docs/deployment/vercel.md](docs/deployment/vercel.md)

---

## Auth & Users

Auth is JWT-based, signed and verified with the `AUTH_SECRET` environment variable (required in every environment). Every user is assigned one of five system roles:

| Role | Level | Highlights |
| --- | --- | --- |
| `admin` | 0 | Full permissions incl. `users:*`, `roles:read` |
| `manager` | 1 | Content/media/taxonomy CRUD + `users:read` |
| `editor` | 2 | Content/media/taxonomy CRUD |
| `writer` | 3 | `content:read/create`, `media:read/create` |
| `viewer` | 4 | `content:read`, `media:read` |

All system roles are fixed (`is_system: true`); custom roles are a v2+ item.

The first admin user is created with `manguito createsuperuser`. Existing users can be promoted to admin with `manguito users:promote --email <email>`, or demoted from admin to a lower role with `manguito users:demote --email <email> --role <role>`.

---

## Feature Scope

### Included in v1

- `npm create @bobbykim/manguito` scaffolder with interactive project setup
- JSON and YAML schema parser with Zod validation
- `defineConfig` — single config file, mode inferred from CLI command
- Build-time codegen: schemas → static Drizzle + Hono + Vue artifacts
- Field types: plain text, rich text, integer, float, boolean, date, image/video/file, enum, paragraph, reference
- Relationship types: one-to-one, one-to-many, many-to-many
- Postgres support via Drizzle ORM with programmatic migrations
- REST API with auto-generated CRUD endpoints per content type
- Role-based auth: admin, manager, editor, writer, viewer
- Storage adapters: local filesystem, AWS S3, Cloudinary
- Minimalist admin panel (Vue 3 + Tailwind)
- Serverless deployment targets (AWS Lambda, Vercel), containerized (Fargate), and traditional Node server mode
- Unit and integration test suite

### Delivered in v2

- Opt-in GraphQL public API (query-only) — see [docs/graphql.md](docs/graphql.md)
- Schema versioning with multi-version API routes — see [docs/schema-versioning.md](docs/schema-versioning.md)
- Programmatic fields: values computed at read time, with batch resolvers, a typed `ctx`, and declared value types (`returns`) that are checked on every read and typed in GraphQL and OpenAPI — see [docs/programmatic-fields.md](docs/programmatic-fields.md)
- OpenAPI documents built at runtime: a public one and a role-filtered admin one (see [Architecture Overview](#architecture-overview))
- Media served from your own domain with an adapter's `public_url` — see [docs/configuration.md](docs/configuration.md#serving-media-from-your-own-domain)
- Custom admin prefix (`admin.prefix`) on every deployment target, with the admin API under `<prefix>/api`
- Query options on public taxonomy lists, and filter values validated against their field's type
- A CI gate on every pull request to `master`

### Planned for v2+

- MongoDB adapter
- Draft / publish workflow
- Webhooks on content change
- Multi-language / i18n support
- Custom role definitions
- Plugin / extension system
- Azure Blob and GCP Storage adapters

The full backlog, including smaller follow-ups to the v2 features, is in [docs/v2/backlog.md](docs/v2/backlog.md).

---

## Architecture Overview

```
manguito.config.ts
        │
        ▼
   Manguito CLI              (@bobbykim/manguito-cms-cli)
   (dev / build / start)
        │
        ▼
  Schema Parser              (@bobbykim/manguito-cms-core)
  + Field Type Registry
  + defineConfig
        │
   ┌────┴──────────────┐
   ▼                   ▼
DB Module           API Layer       (@bobbykim/manguito-cms-db/api)
(Drizzle codegen)   (Hono routes)
   │                   │
   ▼                   ▼
Postgres           Admin Panel      (@bobbykim/manguito-cms-admin)
                   (Vue 3)
```

**Dev mode** — schemas parsed dynamically at startup, file watching enabled, Vite dev server mounted as middleware.

**Production mode** — `manguito build` compiles schemas to static artifacts in `dist/generated/`. The runtime imports pre-built code with no parse overhead. Lambda cold starts are fast.

```
schemas/           ← human-authored source of truth
    └── content-types/blog-post.json
          ↓  manguito build
dist/generated/    ← never hand-edited
    ├── schema.ts      (Drizzle table definitions)
    └── forms.ts       (Vue form component definitions)
```

The OpenAPI documents are not generated at build time: the running app builds them on first request and serves them at `/api/openapi.json` (public, under `api.prefix`) and `/admin/api/openapi.json` (admin, under `admin.prefix`, filtered by the reader's role).

The **Field Type Registry** is the architectural keystone. Every supported field type registers three things simultaneously: a Drizzle column definition, an API serialization shape, and a Vue form component. All three are always in sync because they derive from the same registry entry.

---

## Packages

| Package              | npm                            | Description                                        |
| -------------------- | ------------------------------ | -------------------------------------------------- |
| `manguito-cms-core`  | `@bobbykim/manguito-cms-core`  | Schema parser, field type registry, `defineConfig` |
| `manguito-cms-db`    | `@bobbykim/manguito-cms-db`    | Drizzle module, Postgres adapter, migrations       |
| `manguito-cms-api`   | `@bobbykim/manguito-cms-api`   | Hono app, route generation, storage adapters       |
| `manguito-cms-admin` | `@bobbykim/manguito-cms-admin` | Vue 3 admin panel                                  |
| `manguito-cms-cli`   | `@bobbykim/manguito-cms-cli`   | CLI binary — `manguito` command                    |
| `create-manguito`    | `@bobbykim/create-manguito`    | `npm create @bobbykim/manguito` project scaffolder |

---

## Phases

| Phase                         | Focus                                                         |
| ----------------------------- | ------------------------------------------------------------- |
| [Phase 1](./docs/phase-01.md) | Foundation — stack decisions, repo scaffold, tooling          |
| [Phase 2](./docs/phase-02.md) | `defineConfig` shape + schema parser + field type registry    |
| [Phase 3](./docs/phase-03.md) | DB module — Drizzle codegen from schema, migrations           |
| [Phase 4](./docs/phase-04.md) | Migration strategy for schema changes                         |
| [Phase 5](./docs/phase-05.md) | REST API layer — route generation, request/response contracts |
| [Phase 6](./docs/phase-06.md) | Auth module — JWT, roles, route protection                    |
| [Phase 7](./docs/phase-07.md) | Testing — unit, integration, smoke tests                      |
| [Phase 8](./docs/phase-08.md) | Admin panel — Vue 3, auto-generated forms                     |
| [Phase 9](./docs/phase-09.md) | CLI — `init`, `dev`, `build`, `start`, `validate` commands    |
| Phase 10                      | Deployment — Lambda, Neon (done); CI gate added in v2, publishing is manual |

---

## Repository Structure

```
manguito-cms/
├── packages/
│   ├── core/        # Schema parser, field type registry, defineConfig
│   ├── db/          # Drizzle module, Postgres adapter, migrations
│   ├── api/         # Hono app, route generation, storage adapters
│   ├── admin/       # Vue 3 admin panel
│   ├── cli/         # manguito CLI binary
│   ├── create-manguito/  # `npm create @bobbykim/manguito` scaffolder
│   ├── test-fixtures/  # Shared test fixtures — not published
│   └── test-utils/  # Shared db test helpers — not published
├── apps/
│   └── sandbox/     # Local test harness — not published
│       └── schemas/ # Example content-, paragraph-, taxonomy- and enum-types
├── docs/
│   ├── phase-01.md
│   ├── adr/         # Architecture decision records
│   └── ...
├── .github/
│   ├── workflows/ci.yml        # The `ci` check
│   └── rulesets/master.json    # Protection for master
├── scripts/
│   ├── apply-ruleset.sh        # Applies rulesets/master.json via gh
│   └── lint-plan.sh            # `pnpm lint:plans`
├── turbo.json
├── pnpm-workspace.yaml
└── package.json
```

---

## Contributing

This project is in active early development. If you're interested in collaborating, read through the phase docs in `/docs` to understand where things currently stand before diving in.

### Local development

From a fresh clone, in this order:

```bash
pnpm install
pnpm build:packages              # see note below — required before anything else
cp .env.test.example .env.test   # gitignored; a throwaway container's URL
pnpm db:test:up                  # Postgres 16 on host port 5435
pnpm test
```

**`pnpm build:packages` is not optional on a fresh clone.** `apps/sandbox` runs the
`manguito` CLI by name, and pnpm can only link that bin once `packages/cli/dist`
exists — which it does not in a clone. `build:packages` builds every package under
`packages/` (the same build CI runs) and then re-runs `pnpm install` to link the bins. Skip it and
`pnpm build` fails with `sh: 1: manguito: not found`.

The integration suites read `DB_URL` from the repo-root `.env.test`, which is
gitignored, so a fresh clone must create it from the committed example. Port 5435 is
deliberate: 5432 is commonly taken by a natively installed Postgres.

Other local gates: `pnpm lint`, `pnpm typecheck`, `pnpm smoke`, and
`pnpm lint:plans <file>` for anything under `docs/superpowers/`.

### Workflow and CI

`master` is protected: nobody pushes to it directly, the owner included. Every change
goes through a pull request:

1. Branch from an up-to-date `master` (e.g. `feat/…`, `fix/…`, `docs/…`).
2. Commit with conventional-commit messages: `type(scope): subject`.
3. If the change ships inside a published package, add a changeset (`pnpm changeset`).
4. Open a pull request. It can merge only once the `ci` check passes. No approval is
   required.

`ci` ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml)) runs on every pull
request and every push to `master`, against a throwaway Postgres 16. Its steps:
`pnpm install --frozen-lockfile`, `pnpm lint`,
`pnpm turbo run build --filter="./packages/*"` (what `pnpm build:packages` runs),
`pnpm typecheck`, `pnpm test`, then `pnpm smoke`. Running those locally before you push predicts the result. The ruleset
lives in [`.github/rulesets/master.json`](./.github/rulesets/master.json); see
[ADR 0006](./docs/adr/0006-protected-master-and-ci-gate.md) for the reasoning and the
recovery steps if CI is ever broken from outside.

If a test starts reading a new environment variable, declare it in `turbo.json`'s
`passThroughEnv` for the `test` task. Turborepo hides undeclared variables from tasks.
Locally `.env.test` masks this, so the omission shows up only in CI.

`pnpm build` additionally builds `apps/sandbox`, the demo app, which needs real
storage credentials — `cp apps/sandbox/.env.example apps/sandbox/.env` leaves
`AWS_REGION` empty and `manguito build` then fails with `Region is missing`. For
package development use `pnpm build:packages`, which is self-contained.

Two private packages serve the tests. `packages/test-fixtures` holds the schema and
role-user fixtures and `authenticatedRequest`, and depends only on core.
`packages/test-utils` adds the db helpers (`getTestDb`, `seedRoleUsers`,
`teardownTestData`) for api's tests and the root `globalSetup`. db's tests use their
own helpers built from db's source, since test-utils depends on db. The sandbox smoke
test has its own too: it is an ES module, while test-utils' source is read as
CommonJS, so the two would see different drizzle-orm types.

Releases are cut with Changesets. The version bump goes through a pull request like any other change, then publishing runs from `master`. See [RELEASE.md](./RELEASE.md) for the step-by-step process.

---

## License

[MIT](./LICENSE.md) © Bobby Kim
