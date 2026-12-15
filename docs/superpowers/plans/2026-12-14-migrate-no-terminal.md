# Fail migrate when drizzle-kit can't ask without a terminal — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `manguito migrate`, `migrate --dry-run` and `manguito dev`'s push exit 1 with instructions, instead of succeeding silently, when drizzle-kit needs to ask "rename or create?" and there is no terminal.

**Architecture:** In `packages/db/src/migrations/index.ts`, drizzle-kit keeps inheriting stdio when Manguito has a terminal. Without one, it runs with piped output that Manguito forwards as it arrives and searches for drizzle-kit's no-TTY error; a hit throws a coded error. The CLI catches the code, prints it with a hint, and exits 1.

**Tech Stack:** TypeScript, Node 24, drizzle-kit 0.31.10, Vitest 4, util-linux `script` (tests only).

**Spec:** [docs/superpowers/specs/2026-12-14-migrate-no-terminal-design.md](../specs/2026-12-14-migrate-no-terminal-design.md)

## Global Constraints

- drizzle-kit's no-TTY sentinel, verbatim: `Interactive prompts require a TTY terminal`
- Manguito has a terminal only when `process.stdin.isTTY && process.stdout.isTTY` (drizzle-kit's own test, in its `render10`).
- Error messages, verbatim:
  - `MIGRATION_NEEDS_TERMINAL: drizzle-kit needs to ask whether a column or table was renamed, and there is no terminal to ask in. No migration was written.`
  - `PUSH_NEEDS_TERMINAL: drizzle-kit push needs to ask whether a column or table was renamed, and there is no terminal to ask in. The database was not changed.`
- CLI hints, verbatim:
  - migrate and `--dry-run`: ``If you renamed a field, declare its "column" as the name it had before. Otherwise run `manguito migrate` once in a terminal, answer the question, and commit the migration it writes.``
  - dev startup: ``Run `manguito dev` in a terminal.``
- db throws (ADR 0001: CLI lifecycle guard); it never returns a Result for this.
- With a terminal, drizzle-kit's stdio stays `'inherit'`, as today.
- TypeScript only: no `.js`/`.mjs` files, including test fixtures.
- Changesets: `@bobbykim/manguito-cms-db` patch, `@bobbykim/manguito-cms-cli` patch.
- Gates for every task: `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke` (the test database must be up: `pnpm db:test:up`).

## Review Focus

1. **Only one of stdin/stdout is a terminal** (`manguito migrate | tee log`): drizzle-kit can't prompt, so Manguito must pipe and detect. Pinned in Task 1 (`hasTerminal` cases).
2. **The sentinel arrives split across two output chunks**: detection must still fire. Pinned in Task 1 (detector test).
3. **drizzle-kit fails for another reason** (non-zero exit, no sentinel) without a terminal: still an error, not the coded one and not silence. Pinned in Task 1.
4. **drizzle-kit's normal output disappears in piped mode**: CI logs must still show it. Pinned in Task 1 (forwarding test).
5. **A rename while `manguito dev` is already running without a terminal**: the reload prints the error and keeps serving the last good schema; it doesn't exit. Pinned in Task 3.

---

### Task 1: Detect the no-terminal case in `runGenerate`

**Files:**
- Modify: `packages/db/src/migrations/index.ts` (`runGenerate`; new helpers beside `resolvedPathEnv`)
- Modify: `packages/db/src/index.ts` (export the two codes)
- Create: `packages/db/src/migrations/__tests__/no-terminal.test.ts` (pure helpers)
- Create: `packages/db/src/migrations/__tests__/no-terminal.integration.test.ts` (real drizzle-kit)
- Create: `.changeset/migrate-no-terminal-db.md`

**Interfaces:**
- Produces, exported from `@bobbykim/manguito-cms-db`:
  - `const MIGRATION_NEEDS_TERMINAL = 'MIGRATION_NEEDS_TERMINAL'`
  - `const PUSH_NEEDS_TERMINAL = 'PUSH_NEEDS_TERMINAL'`
- Produces, inside `packages/db/src/migrations/index.ts` (exported from the module for tests, not from the package root):
  - `const DRIZZLE_NO_TTY = 'Interactive prompts require a TTY terminal'`
  - `function hasTerminal(stdin: { isTTY?: boolean }, stdout: { isTTY?: boolean }): boolean`
  - `function runDrizzleKit(args: string[], cwd: string, code: typeof MIGRATION_NEEDS_TERMINAL | typeof PUSH_NEEDS_TERMINAL): Promise<void>`. With a terminal it runs `drizzle-kit <args>` with `stdio: 'inherit'` and throws on a non-zero exit, as `execSync` does today. Without one it spawns with piped stdout and stderr, writes each chunk to `process.stdout` / `process.stderr` as it arrives, and searches the accumulated output of both streams for `DRIZZLE_NO_TTY`. A hit throws `new Error(<the code's message from Global Constraints>)`, whatever the exit code. Otherwise a non-zero exit throws a plain error naming the exit code. Task 2 calls it with `PUSH_NEEDS_TERMINAL`.
- `generateMigration` and `previewMigration` keep their signatures; `runGenerate` calls `runDrizzleKit(['generate', `--config=${configPath}`], cwd, MIGRATION_NEEDS_TERMINAL)` in place of `execSync`.

The integration tests run under Vitest, whose worker has no terminal, so `runGenerate` takes the piped path there. Model the fixture on `packages/db/src/migrations/__tests__/preview.integration.test.ts`: its own `TMP_DIR` (`tests/.tmp-no-terminal`), `writeConfig()`, and a `registryWith(fields)` built through `generateSchemaFile`. A field's `db_column.column_name` models the parser's invariant, `column ?? name` (`packages/core/src/parser/parseSchema.ts`, `const column = f.column ?? f.name`).

- [ ] **Step 1: Write the failing pure-helper tests** in `no-terminal.test.ts`:
  - `hasTerminal` is true only for `{ isTTY: true }, { isTTY: true }`; false for each of the three other combinations, including `isTTY` undefined. *Mutation:* checking stdin only (Review Focus 1).
  - The detector: write the detection so the accumulated text is searched, and test that `DRIZZLE_NO_TTY` split across two chunks (`'Interactive prompts req'`, `'uire a TTY terminal'`) is found. Name the function under test after what you build (for example a small `createOutputWatch()` with `push(chunk)` and `found()`), and export it from the module. *Mutation:* searching each chunk alone (Review Focus 2).

- [ ] **Step 2: Write the failing integration tests** in `no-terminal.integration.test.ts`. Start each from a first migration of `content_prev_test`-style table with field `title` (column `title`), written by `generateMigration`.
  - `throws MIGRATION_NEEDS_TERMINAL on a rename and writes nothing`: rename the field to `heading` with `column_name: 'heading'`; `await expect(generateMigration(CONFIG_PATH, MIGRATIONS_FOLDER)).rejects.toThrow(/^MIGRATION_NEEDS_TERMINAL: /)`; the folder state (as `folderState()` in the preview test) is unchanged. *Mutation:* today's `runGenerate`, which trusts exit code 0.
  - `previewMigration throws the same and leaves the folder as it was`: same rename, `previewMigration` rejects with `/^MIGRATION_NEEDS_TERMINAL: /`, folder unchanged. *Mutation:* detection only on `generateMigration`'s path.
  - `a rename that keeps its column generates no question` (spec fix 1, declare `column`): field `heading` with `column_name: 'title'`; `generateMigration` resolves to `[]`. *Mutation:* a detector that fails every no-terminal run.
  - `forwards drizzle-kit's output`: spy on `process.stdout.write` during a clean `generateMigration`; some call contains `Reading config file`. *Mutation:* piping without forwarding (Review Focus 4).
  - `another drizzle-kit failure still throws, without the code`: point the config's `schema` at a missing file; `generateMigration` rejects, and the message does not start with `MIGRATION_NEEDS_TERMINAL`. Before writing the assertion, run drizzle-kit by hand on that config and record its exit code in a test comment; if it exits 0 with no sentinel, pick a failure that exits non-zero instead. *Mutation:* swallowing a non-zero exit in piped mode (Review Focus 3).

- [ ] **Step 3: Run them and see them fail**

Run: `pnpm --filter @bobbykim/manguito-cms-db exec dotenv -e ../../.env.test -- vitest run src/migrations/__tests__/no-terminal`
Expected: the helper tests fail on missing exports; the rename tests fail because `generateMigration` resolves `[]`.

- [ ] **Step 4: Implement** `hasTerminal`, the output watch, `runDrizzleKit` and the exported codes as in Interfaces, using `spawn` from `node:child_process` with `env: resolvedPathEnv()` and the given `cwd`. Export `MIGRATION_NEEDS_TERMINAL` and `PUSH_NEEDS_TERMINAL` from `packages/db/src/index.ts` beside the existing migration exports.

- [ ] **Step 5: Run the tests and see them pass**, then verify red under each named mutation by applying it, running the file, and reverting it.

- [ ] **Step 6: Write the changeset** `.changeset/migrate-no-terminal-db.md` (`'@bobbykim/manguito-cms-db': patch`): without a terminal, `generateMigration` and `previewMigration` throw `MIGRATION_NEEDS_TERMINAL` when drizzle-kit needs to ask whether a column or table was renamed, instead of returning as if no migration were needed; the codes are exported.

- [ ] **Step 7: Run every gate** (Global Constraints) and commit:

```bash
git add packages/db .changeset/migrate-no-terminal-db.md
git commit -m "fix(db): throw when drizzle-kit generate can't ask without a terminal"
```

### Task 2: The same for `runDevMigration` (`drizzle-kit push`)

**Files:**
- Modify: `packages/db/src/migrations/index.ts` (`runDevMigration`)
- Create: `packages/db/src/migrations/__tests__/push-no-terminal.integration.test.ts`
- Modify: `.changeset/migrate-no-terminal-db.md` (one sentence for push)

**Interfaces:**
- Consumes: `runDrizzleKit(args, cwd, PUSH_NEEDS_TERMINAL)` from Task 1.
- Produces: `runDevMigration(configPath: string): Promise<void>`, unchanged signature; it throws `PUSH_NEEDS_TERMINAL: …` without a terminal when push must ask.

`drizzle-kit push` compares the whole database with the schema file, so the test must not run in the shared test database: it would offer to drop every other table. Use a dedicated database, as `packages/db/src/migrations/__tests__/migrations.integration.test.ts` does (`withDatabase`, `onAdmin`, `CREATE DATABASE` in `beforeAll`, `DROP DATABASE` in `afterAll`), named `manguito_test_push_no_terminal`. The test's drizzle config uses that database's URL in `dbCredentials`.

- [ ] **Step 1: Write the failing test** `throws PUSH_NEEDS_TERMINAL on a rename and leaves the column as it was`: push a schema with table `posts` (`id`, `title`) via `runDevMigration`; change `title` to `headline` in the schema file; `await expect(runDevMigration(CONFIG_PATH)).rejects.toThrow(/^PUSH_NEEDS_TERMINAL: /)`; `information_schema.columns` for `posts` still lists `title` and not `headline`. *Mutation:* `runDevMigration` left on `execSync` (detection only in `runGenerate`).

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @bobbykim/manguito-cms-db exec dotenv -e ../../.env.test -- vitest run src/migrations/__tests__/push-no-terminal`
Expected: FAIL; the promise resolves.

- [ ] **Step 3: Implement**: `runDevMigration` calls `runDrizzleKit(['push', `--config=${configPath}`], path.dirname(configPath), PUSH_NEEDS_TERMINAL)`.

- [ ] **Step 4: Run it and see it pass**, then verify red under the mutation.

- [ ] **Step 5: Add to the db changeset**: `runDevMigration` throws `PUSH_NEEDS_TERMINAL` in the same case.

- [ ] **Step 6: Run every gate** and commit:

```bash
git add packages/db .changeset/migrate-no-terminal-db.md
git commit -m "fix(db): throw when drizzle-kit push can't ask without a terminal"
```

### Task 3: Report it in the CLI, and update the docs

**Files:**
- Modify: `packages/cli/src/commands/migrate.ts` (around `generateMigration` and `previewMigration`)
- Modify: `packages/cli/src/commands/dev.ts` (startup `runDevMigration` in `runDev`)
- Modify: `packages/cli/tests/migrate.test.ts`, `packages/cli/tests/dev.test.ts`
- Modify: `docs/schema-versioning.md` ("Renaming a field"), `docs/v2/backlog.md`, `docs/v2/schema-versioning.md` ("Deferred")
- Create: `.changeset/migrate-no-terminal-cli.md`

**Interfaces:**
- Consumes: `MIGRATION_NEEDS_TERMINAL`, `PUSH_NEEDS_TERMINAL` from `@bobbykim/manguito-cms-db`. An error is the coded one when `err instanceof Error && err.message.startsWith(`${CODE}: `)`.
- `migrate`: when `generateMigration` (standard flow) or `previewMigration` (`--dry-run`) throws the coded error, `printGuidedError(err.message, <migrate hint>)` and `process.exit(1)`. Any other error propagates as today.
- `dev` startup: when `runDevMigration` throws `PUSH_NEEDS_TERMINAL`, `printGuidedError(err.message, <dev hint>)` and `process.exit(1)`. The reload path (`onSchemaFileChange`'s existing `catch` that prints `⚠ drizzle-kit push failed: …`) is unchanged.

Both test files mock `@bobbykim/manguito-cms-db` with a factory; add the two constants to each mock with their real values.

- [ ] **Step 1: Write the failing tests**
  - `migrate.test.ts`, `prints the no-terminal error with its fixes and exits 1`: `generateMigration` rejects with `new Error('MIGRATION_NEEDS_TERMINAL: <the db message>')`; expect `process.exit(1)`, stderr containing the message and the whole migrate hint, and `applyMigrations` not called. *Mutation:* no catch (an uncaught throw, no hint).
  - `migrate.test.ts`, `--dry-run prints the same and exits 1`: `previewMigration` rejects the same way. *Mutation:* catch only around `generateMigration`.
  - `migrate.test.ts`, `other generate errors still propagate`: `generateMigration` rejects with `new Error('boom')`; `runMigrate` rejects with `boom` and `process.exit` is not called with 1 by the new catch. *Mutation:* catching every error as the coded one.
  - `dev.test.ts`, `exits 1 with the push error and its hint at startup`: `runDevMigration` rejects once with the `PUSH_NEEDS_TERMINAL` error; expect exit 1, stderr with the message and the dev hint, and the Vite server not created. *Mutation:* no catch at startup.
  - `dev.test.ts`, `keeps running when a reload's push needs a terminal` (Review Focus 5): startup push resolves, the reload's push rejects with the `PUSH_NEEDS_TERMINAL` error (use `watchOneSchemaEdit()`); stderr contains `PUSH_NEEDS_TERMINAL`, `process.exit` is not called, and `createCmsApp` ran only at startup. *Mutation:* exiting on the coded error in the reload path too.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @bobbykim/manguito-cms-cli exec vitest run tests/migrate.test.ts tests/dev.test.ts`
Expected: the new tests fail; the rest pass.

- [ ] **Step 3: Implement** the catches in `migrate.ts` and `dev.ts` as in Interfaces, with the hints from Global Constraints.

- [ ] **Step 4: Run them and see them pass**, then verify red under each mutation.

- [ ] **Step 5: Update the docs**
  - `docs/schema-versioning.md`, the "Always declare `column`" note under "Renaming a field": replace the bullet that says `manguito migrate` "writes **no migration**, and still exits successfully" with: run without a terminal, `manguito migrate` (and `--dry-run`) stops with `MIGRATION_NEEDS_TERMINAL` and exits 1, and the two fixes from the migrate hint. Mention `manguito dev` stops with `PUSH_NEEDS_TERMINAL`.
  - `docs/v2/backlog.md`: delete "A migration run without a terminal can silently do nothing" and its "Suggested order" line; renumber.
  - `docs/v2/schema-versioning.md`, "Deferred": delete the "Non-interactive migrations can do nothing silently" bullet.

- [ ] **Step 6: Write the changeset** `.changeset/migrate-no-terminal-cli.md` (`'@bobbykim/manguito-cms-cli': patch`): without a terminal, `manguito migrate` and `migrate --dry-run` exit 1 with `MIGRATION_NEEDS_TERMINAL` and how to fix it, instead of reporting success with no migration; `manguito dev` exits 1 at startup with `PUSH_NEEDS_TERMINAL`.

- [ ] **Step 7: Run every gate** and commit:

```bash
git add packages/cli docs .changeset/migrate-no-terminal-cli.md
git commit -m "fix(cli): stop migrate and dev when drizzle-kit can't ask without a terminal"
```

### Task 4: Prove the terminal path and fix 2 end to end

**Files:**
- Create: `packages/cli/tests/migrate-terminal.test.ts`

**Interfaces:**
- Consumes: the built `packages/db/dist/index.mjs` (`generateMigration`). The test lives in the cli package because turbo builds the cli's dependencies before its tests (`"test": { "dependsOn": ["^build"] }` in `turbo.json`); the db package's own tests run without its build.

Nothing in Tasks 1–3 runs drizzle-kit with a real terminal, so "with a terminal, nothing changes" is unproven, and so is the hint's "run once in a terminal" fix. This test runs Manguito's `generateMigration` from the built package under `script`, which gives it a pseudo-terminal.

Setup:
- Temp project: `packages/db/tests/.tmp-cli-terminal` (git-ignored by `.tmp-*/`). It sits under `packages/db` so its `schema.ts` resolves `drizzle-orm/pg-core`, and so `drizzle-kit` is on `packages/db/node_modules/.bin`. It holds a hand-written `schema.ts` (`pgTable('posts', { id: text('id').primaryKey(), title: text('title') })`) and `drizzle.config.ts` (`dialect: 'postgresql'`, `schema: './schema.ts'`, `out: './migrations'`).
- Runner: `node --input-type=module -e "$RUNNER"`, where the `RUNNER` env var holds inline code (no `.js` file) that `await import(process.env.DB_DIST)`, calls `generateMigration(process.env.CONFIG, process.env.OUT)`, prints `FILES <json>`, and on a throw prints `ERROR <message>` and exits 1. Run it with `cwd: packages/db` so `resolvedPathEnv()` finds `drizzle-kit`. `DB_DIST` is `pathToFileURL(<abs>/packages/db/dist/index.mjs).href`.
- With a terminal: `spawn('script', ['-qec', 'node --input-type=module -e "$RUNNER"', '/dev/null'], { cwd, env })`. When its output contains `created or renamed`, write `'\r'` to its stdin (drizzle-kit's first option). `script -e` passes the child's exit code through.
- `describe.skipIf(process.platform !== 'linux')`; CI runs on `ubuntu-latest`, where `script` is util-linux. Timeout 60 s.

- [ ] **Step 1: Write the test** `a rename stops without a terminal, is answered in one, and then passes without one`:
  1. Without a terminal (plain `spawn` with pipes): the first migration, `FILES` with one name.
  2. Rename `title` to `headline` in `schema.ts`. Without a terminal: exit 1, output contains `ERROR MIGRATION_NEEDS_TERMINAL: `, no new `.sql` file.
  3. Under `script`: exit 0, `FILES` with one name, one new `.sql` file.
  4. Without a terminal again: exit 0, `FILES []`.
  *Mutations:* always piping (step 3 fails with the coded error); no detection (step 2 exits 0).

- [ ] **Step 2: Build and run it**

Run: `pnpm build:packages && pnpm --filter @bobbykim/manguito-cms-cli exec vitest run tests/migrate-terminal.test.ts`
Expected: PASS (Tasks 1–3 are in). Then verify red under each mutation: apply it in `packages/db/src/migrations/index.ts`, rebuild db, run, revert, rebuild.

- [ ] **Step 3: Run every gate** and commit:

```bash
git add packages/cli/tests/migrate-terminal.test.ts
git commit -m "test(cli): prove drizzle-kit still prompts in a terminal and a committed answer clears the error"
```
