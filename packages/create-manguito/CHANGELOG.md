# @bobbykim/create-manguito

## 0.2.1

### Patch Changes

- d62c2e9: New projects type-check `src`, so programmatic resolvers and the generated `src/manguito-env.d.ts` are checked.

## 0.2.0

### Minor Changes

- d79d135: Require Node.js 24 or later. Every package's `engines.node` is now `>=24.0.0`, and projects that `npm create @bobbykim/manguito` scaffolds require Node 24 too, with `@types/node` `^24.0.0`. Node 22 leaves long-term support in April 2027.

  **Breaking:** on Node 22, npm warns that the packages don't support your Node version, and it refuses to install them if you set `engine-strict`. Upgrade to Node 24 first, ideally to 24.24.0 or later, which carries the December 9, 2026 security fixes. In an existing scaffolded project, also raise `engines.node` and `@types/node` in your `package.json`.

## 0.1.2

### Patch Changes

- 0cbc34b: The generated README lists the `version:*` commands, shows `schemas/versions/`
  in the project tree, and explains that a new project's API is already served as v1.

## 0.1.1

### Patch Changes

- e0ff9a8: Fix a freshly scaffolded project failing to run under pnpm. Four scaffold issues are corrected so `manguito validate` / `manguito dev` work out of the box:

  - Package scripts now pass `--env .env` (`manguito dev --env .env`, etc.), so `pnpm dev`/`migrate`/… actually load the `.env` file instead of erroring with `DB_URL_MISSING`.
  - The example schema files are renamed to carry their required machine-name prefix (`content--blog_post.json`, `taxonomy--tag.json`); the parser rejects filenames without it.
  - An empty `schemas/enum-types/` folder is scaffolded (with a `.gitkeep`); the parser errors on a missing schema folder.
  - `drizzle-kit` is added as a direct devDependency, so its bin resolves on PATH under pnpm (which does not link transitive-dependency bins) when `manguito dev`/`build` run migrations.
