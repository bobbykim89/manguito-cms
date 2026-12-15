# Fail when drizzle-kit prints an error and exits 0 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `manguito migrate`, `migrate --dry-run` and `manguito dev` stop with exit 1 when drizzle-kit prints an error and exits 0, with or without a terminal.

**Architecture:**
- `runDrizzleKit` in `packages/db/src/migrations/index.ts` always pipes drizzle-kit's stderr and forwards it as it arrives.
  - With a terminal, stdin and stdout stay inherited, so drizzle-kit can still ask its questions.
  - A stderr line that starts with an error name throws `DRIZZLE_KIT_FAILED`, after the no-TTY check and before the exit-code check.
- The CLI prints that error without a hint and exits 1. A `dev` reload prints it and keeps serving.

**Tech Stack:** TypeScript, Node 24, drizzle-kit 0.31.10, Vitest 4, util-linux `script` (tests only).

**Spec:** [docs/superpowers/specs/2026-12-15-drizzle-kit-swallowed-errors-design.md](../specs/2026-12-15-drizzle-kit-swallowed-errors-design.md)

## Global Constraints

- **New exported code:** `DRIZZLE_KIT_FAILED = 'DRIZZLE_KIT_FAILED'`, from `packages/db/src/migrations/index.ts` and re-exported by `packages/db/src/index.ts`, next to `MIGRATION_NEEDS_TERMINAL` and `PUSH_NEEDS_TERMINAL`.
- **Messages, verbatim.** `<line>` is the first matching stderr line with trailing whitespace (including `\r`) removed.
  - generate: `DRIZZLE_KIT_FAILED: drizzle-kit generate reported an error. Its output is above. First error: <line>`
  - push: `DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed. Its output is above. First error: <line>`
  - Which message is used depends on `args[0]` (`'push'` or anything else).
- **Error line rule:** a stderr line matching `/^\[?(?:[A-Za-z0-9_$]*Error|error)(?:[:\s[\]]|$)/`. The lowercase `error` is pg's `DatabaseError`, added after the final review. The bare `Error` and `[Error: msg]` shapes were added after the pre-PR `/code-review`. Only stderr is checked, never stdout.
- **Precedence:**
  1. the no-TTY sentinel on either stream (today's coded messages, unchanged)
  2. an error line on stderr gives `DRIZZLE_KIT_FAILED`, whatever the exit code
  3. a non-zero exit gives today's `drizzle-kit <cmd> exited with …`
- **stdio:** with a terminal (`hasTerminal`) `['inherit', 'inherit', 'pipe']`; without one `['ignore', 'pipe', 'pipe']`, as today. stderr is forwarded to `process.stderr` in both modes.
- **The line watch keeps memory bounded:** only the current partial line and the first error line, never the whole stream.
- **CLI:** `DRIZZLE_KIT_FAILED` is printed with `printGuidedError(err.message)`, no hint.
  - `migrate` and `--dry-run` exit 1.
  - `dev` exits 1 at startup.
  - A `dev` reload returns without exiting.
- **db throws** (ADR 0001, CLI lifecycle guard), as `runDrizzleKit` already does.
- **TypeScript only.** No `.js` or `.mjs` files.
- **Changesets:** `@bobbykim/manguito-cms-db` patch (Task 1), `@bobbykim/manguito-cms-cli` patch (Task 2).
- **Gates before the branch is done:** `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`. The test database must be up (`pnpm db:test:up`).

## Review Focus

1. **The error line is the last thing drizzle-kit writes, with no trailing newline:** it must still be found when the stream closes. Pinned in Task 1, test "finds an error line with no trailing newline".
2. **Windows line endings (`Error: boom\r\n`):** the quoted line must not carry `\r`. Pinned in Task 1 in the same test file, test "quotes the first error line without its line ending".
3. **An error line together with a non-zero exit:** the more useful `DRIZZLE_KIT_FAILED` wins over "exited with status 1". Pinned in Task 1, test "prefers the printed error to the exit status".
4. **A long stack on stderr:** only the first error line is quoted, and the rest stays in the forwarded output. Pinned in Task 1's integration tests, which assert the message ends at the first line (no `\n    at`).
5. **A schema reload in `dev` that hits the error:** the server keeps serving and the message is printed. Pinned in Task 2.

---

### Task 1: Detect printed errors in `runDrizzleKit`

**Files:**
- Modify: `packages/db/src/migrations/index.ts` (`runDrizzleKit`, new `DRIZZLE_KIT_FAILED`, new line watch)
- Modify: `packages/db/src/index.ts` (export `DRIZZLE_KIT_FAILED`)
- Test: `packages/db/src/migrations/__tests__/run-drizzle-kit.test.ts`, `no-terminal.integration.test.ts`, `push-no-terminal.integration.test.ts`
- Create: `.changeset/drizzle-kit-errors-db.md`

**Interfaces:**
- Produces:
  - `export const DRIZZLE_KIT_FAILED = 'DRIZZLE_KIT_FAILED'`
  - The two messages from Global Constraints, thrown as `Error` by `generateMigration`, `previewMigration` and `runDevMigration`.
  - The internal line watch is the builder's choice: a new helper, or `createOutputWatch` grown to take a predicate. Keep `createOutputWatch(needle)`'s current contract; `no-terminal.test.ts` tests it.

- [ ] **Step 1: Write the unit tests** in `run-drizzle-kit.test.ts`, in a new `describe('runDrizzleKit: errors drizzle-kit prints')`. Reuse the existing `PassThrough` and mocked-`spawn` pattern from "finds the no-TTY error split on stderr…", with a small local helper that writes a list of `[stream, text]` chunks and then emits `close` with a given status. Silence `process.stdout.write` and `process.stderr.write` with spies, as that test does.
  - `"rejects with DRIZZLE_KIT_FAILED for an error line on stderr, split across chunks"`: write `'Err'`, then `'or: boom\n    at x\n'` on stderr, then close 0. Expect a rejection with the exact generate message, `First error: Error: boom`. *Mutation rejected:* each chunk checked on its own.
  - `"ignores a Node warning on stderr"`: write `'(node:123) [DEP0040] DeprecationWarning: The punycode module is deprecated.\n'` on stderr, then close 0. Expect it to resolve. *Mutation:* any stderr output fails the run.
  - `"ignores an error-shaped line on stdout"`: write `'Error: boom\n'` on **stdout**, then close 0. Expect it to resolve. *Mutation:* stdout checked too.
  - `"finds an error line with no trailing newline"`: write `'Error: boom'` on stderr, then close 0. Expect a rejection ending `First error: Error: boom`. *Mutation:* only newline-terminated lines checked.
  - `"quotes the first error line without its line ending"`: write `'TypeError: first\r\nError: second\r\n'` on stderr. Expect the message to end exactly `First error: TypeError: first`. *Mutation:* quoting the last match, or keeping `\r`.
  - `"prefers the printed error to the exit status"`: write `'Error: boom\n'`, then close **1**. Expect `/^DRIZZLE_KIT_FAILED: /`. *Mutation:* exit code checked before error lines.
  - `"uses the push wording for push"`: call with `['push', '--config=x.ts']` and `PUSH_NEEDS_TERMINAL`, write `'Error: boom\n'`, close 0. Expect the exact push message. *Mutation:* one message for both commands.
  - `"keeps the no-TTY error first"`: write `` `Error: ${DRIZZLE_NO_TTY} (…)\n` `` on stderr, close 0. Expect `/^MIGRATION_NEEDS_TERMINAL: /`. *Mutation:* error-line rule checked before the sentinel.
  - `"pipes only stderr when there is a terminal"`: define `isTTY: true` on `process.stdin` and `process.stdout` (restore afterwards), run with the default mock. Expect `spawn`'s options `stdio` to equal `['inherit', 'inherit', 'pipe']`. *Mutation:* stderr still inherited with a terminal, which blinds the check there.

- [ ] **Step 2: Run and see them fail.**
  Run: `cd packages/db && npx dotenv -e ../../.env.test -- vitest run src/migrations/__tests__/run-drizzle-kit.test.ts`
  Expected: the new tests fail (the ignore tests may already pass; that's expected, as they guard against over-matching), and the existing three pass.

- [ ] **Step 3: Implement the change in `runDrizzleKit`.**
  - Export `DRIZZLE_KIT_FAILED`, and re-export it from `packages/db/src/index.ts`.
  - Set stdio per Global Constraints, and feed stderr chunks to the line watch alongside the existing sentinel watches.
  - On `close`, flush the partial last line, then apply the precedence order.

- [ ] **Step 4: Run them and see them pass.** Same command. Expected: all tests in the file pass.

- [ ] **Step 5: Write the integration tests** in `no-terminal.integration.test.ts`, in a new `describe('when drizzle-kit prints an error')`. The file's `beforeEach` already writes a first migration. Overwrite `SCHEMA_PATH` directly with broken source.
  - `"generateMigration throws DRIZZLE_KIT_FAILED for a schema that doesn't compile, and writes nothing"`: schema `"import { pgTable, text } from 'drizzle-orm/pg-core'\nexport const t = pgTable('content_no_tty', { a: text( })\n"`.
    - Expect a rejection matching `/^DRIZZLE_KIT_FAILED: drizzle-kit generate reported an error\. Its output is above\. First error: Error: Transform failed/`.
    - Expect the message to contain no `\n`.
    - Expect `folderState()` to be unchanged.
    - *Mutation:* today's code, which trusts exit 0.
  - `"…for a schema that throws while loading"`: the schema imports `pgTable`, then `throw new Error('boom from schema')`. Expect `/First error: Error: boom from schema$/`. *Mutation:* watching only for `Transform failed`.
  - `"previewMigration throws the same"`: use the syntax-error schema and expect `/^DRIZZLE_KIT_FAILED: drizzle-kit generate /`. *Mutation:* preview stops going through `runGenerate`.

  In `push-no-terminal.integration.test.ts`, add `"throws DRIZZLE_KIT_FAILED for a schema that doesn't compile"`:
  - write the syntax-error source to `SCHEMA_PATH`;
  - expect `runDevMigration(CONFIG_PATH)` to reject matching `/^DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed\. Its output is above\. First error: Error: Transform failed/`;
  - *Mutation:* detection only in `runGenerate`.

- [ ] **Step 6: Run the integration tests.**
  Run: `cd packages/db && npx dotenv -e ../../.env.test -- vitest run src/migrations/__tests__/no-terminal src/migrations/__tests__/push-no-terminal`
  Expected: all pass. The existing no-TTY tests pass unchanged; their exact messages are precedence's guard.
  To prove the generate test can fail, briefly revert the `close` handler's error-line branch. Expect the new tests to fail, then restore it.

- [ ] **Step 7: Add the changeset** `.changeset/drizzle-kit-errors-db.md`, `'@bobbykim/manguito-cms-db': patch`. It covers:
  - `generateMigration`, `previewMigration` and `runDevMigration` throw `DRIZZLE_KIT_FAILED` when drizzle-kit prints an error and exits 0, with or without a terminal;
  - drizzle-kit's stderr is now always piped and forwarded;
  - the code is exported.

- [ ] **Step 8: Run the db package's full suite, then commit.**
  Run: `pnpm --filter @bobbykim/manguito-cms-db test && pnpm --filter @bobbykim/manguito-cms-db typecheck && pnpm --filter @bobbykim/manguito-cms-db lint`
  Expected: all three exit 0.
  ```bash
  git add packages/db .changeset/drizzle-kit-errors-db.md
  git commit -m "fix(db): fail when drizzle-kit prints an error and exits 0"
  ```

### Task 2: Report `DRIZZLE_KIT_FAILED` in `migrate` and `dev`

**Files:**
- Modify: `packages/cli/src/commands/migrate.ts` (`withTerminalCheck`)
- Modify: `packages/cli/src/commands/dev.ts` (startup catch around `runDevMigration`, and the reload catch in `onSchemaFileChange`)
- Test: `packages/cli/tests/migrate.test.ts`, `packages/cli/tests/dev.test.ts`
- Create: `.changeset/drizzle-kit-errors-cli.md`

**Interfaces:**
- Consumes: `DRIZZLE_KIT_FAILED` from `@bobbykim/manguito-cms-db` (Task 1). Add `DRIZZLE_KIT_FAILED: 'DRIZZLE_KIT_FAILED'` to the `vi.mock('@bobbykim/manguito-cms-db', …)` factories in both test files, next to `PUSH_NEEDS_TERMINAL`.

- [ ] **Step 1: Write the failing tests.**
  - `migrate.test.ts`, inside `describe('drizzle-kit needs a terminal')` (rename it to `'drizzle-kit errors'`), with `const FAILED = 'DRIZZLE_KIT_FAILED: drizzle-kit generate reported an error. Its output is above. First error: Error: boom'`:
    - `"prints a drizzle-kit error and exits 1"`: `generateMigration` rejects with `FAILED`. Expect `process.exit(1)`, stderr to contain `FAILED`, stderr not to contain `HINT`, and `applyMigrations` not called. *Mutation:* error left uncaught (a stack trace).
    - `"--dry-run prints a drizzle-kit error and exits 1"`: the same with `previewMigration` and `{ dryRun: true }`.
    - The existing `"lets other generate errors propagate"` stays as is; it pins that `exited with status 1` still propagates.
  - `dev.test.ts`, next to the `PUSH_NEEDS_TERMINAL` tests:
    - `"exits 1 with a drizzle-kit error at startup"`: `runDevMigration` rejects once with `'DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed. Its output is above. First error: Error: boom'`. Expect `process.exit(1)`, stderr to contain the message, and `createViteServer` not called. *Mutation:* only `PUSH_NEEDS_TERMINAL` caught.
    - `"keeps running when a reload's push reports a drizzle-kit error"`: the same pattern as the reload test above it (`watchOneSchemaEdit`, resolve once, then reject with the message). Expect stderr to contain `DRIZZLE_KIT_FAILED`, stderr not to contain `drizzle-kit push failed:`, exit not called, and `createCmsApp` called once. *Mutation:* a reload that exits, or one that reports through the generic `⚠ drizzle-kit push failed:` line.

- [ ] **Step 2: Run and see them fail.**
  Run: `cd packages/cli && npx dotenv -e ../../.env.test -- vitest run tests/migrate.test.ts tests/dev.test.ts`
  Expected: the four new tests fail, and the rest pass.

- [ ] **Step 3: Implement.**
  - `withTerminalCheck`: when the message starts with `` `${DRIZZLE_KIT_FAILED}: ` ``, call `printGuidedError(err.message)` and `process.exit(1)`.
  - `dev.ts` startup catch: the same.
  - `onSchemaFileChange`'s catch: `printGuidedError(err.message)` and `return`, before the generic `⚠ drizzle-kit push failed:` branch.

- [ ] **Step 4: Run and see them pass.** Same command. Expected: all pass.

- [ ] **Step 5: Add the changeset** `.changeset/drizzle-kit-errors-cli.md`, `'@bobbykim/manguito-cms-cli': patch`. It says that `migrate`, `migrate --dry-run` and `dev` stop with drizzle-kit's error, where they used to report success; a `dev` reload prints it and keeps serving.

- [ ] **Step 6: Run the package checks and commit.**
  Run: `pnpm --filter @bobbykim/manguito-cms-cli typecheck && pnpm --filter @bobbykim/manguito-cms-cli lint`
  Expected: exit 0.
  ```bash
  git add packages/cli .changeset/drizzle-kit-errors-cli.md
  git commit -m "fix(cli): stop migrate and dev when drizzle-kit reports an error"
  ```

### Task 3: Prove it with a terminal, and close the backlog item

**Files:**
- Test: `packages/cli/tests/migrate-terminal.test.ts`
- Modify: `docs/v2/backlog.md` (delete the "A Drizzle schema that doesn't compile is a silent migration no-op" section)
- Modify: `docs/superpowers/specs/2026-12-15-drizzle-kit-swallowed-errors-design.md` (Status line)

**Interfaces:**
- Consumes: the built db package (`dist/index.mjs`) with Task 1's behaviour; the file's `RUNNER`, `runInTerminal`, `runPiped`, `shown`, `ENV`.

- [ ] **Step 1: Write the test.** In the generate `describe`, add `"a schema that doesn't compile stops the run, with and without a terminal"`:
  - write `join(PROJECT, 'schema.ts')` with the syntax-error source from Task 1;
  - `runInTerminal()`: expect status 1 and output containing `ERROR DRIZZLE_KIT_FAILED: `;
  - `runPiped()`: the same;
  - finally restore a valid schema with `writeSchema('headline')`, so the test's order doesn't matter.

  *Mutation:* stderr inherited when there is a terminal. The terminal run then prints drizzle-kit's error, exits 0 and shows `FILES []`.

- [ ] **Step 2: Build db and run.**
  Run: `pnpm --filter @bobbykim/manguito-cms-db build && cd packages/cli && npx dotenv -e ../../.env.test -- vitest run tests/migrate-terminal.test.ts`
  Expected: all pass. The existing rename tests pass, which proves that piping stderr leaves drizzle-kit's question working.
  To prove the new test can fail, set the terminal stdio back to `'inherit'` in db, rebuild, and run. Expect the new test to fail. Then restore and rebuild.

- [ ] **Step 3: Update the docs.**
  - Delete the backlog section.
  - Set the spec's Status to `Approved and implemented (branch fix/drizzle-kit-swallowed-errors).`
  - Run `pnpm lint:plans docs/superpowers/specs/2026-12-15-drizzle-kit-swallowed-errors-design.md docs/superpowers/plans/2026-12-15-drizzle-kit-swallowed-errors.md`. Expected: "Plan checks passed."

- [ ] **Step 4: Run every gate and commit.**
  Run: `pnpm lint && pnpm build:packages && pnpm typecheck && pnpm test && pnpm smoke`
  Expected: every command exits 0.
  ```bash
  git add packages/cli/tests/migrate-terminal.test.ts docs/v2/backlog.md docs/superpowers/specs/2026-12-15-drizzle-kit-swallowed-errors-design.md
  git commit -m "test(cli): prove drizzle-kit errors stop migrate in a terminal too"
  ```
