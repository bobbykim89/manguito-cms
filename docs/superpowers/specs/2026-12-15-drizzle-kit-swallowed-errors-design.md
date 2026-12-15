# Fail when drizzle-kit prints an error and exits 0

**Status:** Approved and implemented (branch fix/drizzle-kit-swallowed-errors).
**Size:** Small change. Fixes [#161](https://github.com/bobbykim89/manguito-cms/issues/161),
which was listed in [the v2 backlog](../../v2/backlog.md) §1 and removed when this shipped.

## Why

`drizzle-kit generate` and `drizzle-kit push` catch the errors they hit, print
them to stderr and **exit 0**. #161 found one case: a generated `schema.ts`
that doesn't compile. `manguito migrate` then prints "No new migration files
generated", `--dry-run` prints "No new migration would be generated", and
`manguito dev` starts on a database that doesn't match the schema.

PR #159 ([spec](2026-12-14-migrate-no-terminal-design.md)) fixed one member of
this family, the missing-terminal error, by watching for its exact wording, and
only when Manguito has no terminal. This change treats the whole family as
failures, with or without a terminal.

## What drizzle-kit does, measured

drizzle-kit 0.31.10, 2026-12-15, in a scratch project, with `push` against a
freshly created empty database:

| `schema.ts` | `generate` | `push` |
|---|---|---|
| Syntax error | stderr `Error: Transform failed with 1 error:`, then `…/schema.ts:2:49: ERROR: Unexpected "}"` and a stack; exit 0; nothing written | the same; exit 0 |
| Throws on load (`throw new Error('boom')`) | stderr `Error: boom` and a stack; exit 0 | the same; exit 0 |
| Valid, with changes (new table, added column) | stderr empty; exit 0; migration written | stderr empty; exit 0 |

The source agrees. `push`'s handler in `bin.cjs` ends
`} catch (e4) { console.error(e4); } process.exit(0);`. `console.error` of an
`Error` prints `<Name>: <message>` and then the stack. `generate` behaves the
same in the measurements above. `migrate`'s handler (used by
`applyMigrations`) instead exits 1 after printing, so it is already handled by
the exit code.

With a terminal: running `drizzle-kit generate` from a pseudo-terminal
(`script`) with stdio `['inherit', 'inherit', 'pipe']`, the rename question
appeared, Enter answered it and the migration was written. Piping stderr alone
doesn't stop drizzle-kit asking. Its prompt check (`render10`) reads only
stdin's and stdout's `isTTY`.

## Goals

- `manguito migrate` and `manguito migrate --dry-run` exit 1 when drizzle-kit
  prints an error, whatever its exit code, with or without a terminal.
- `manguito dev` stops at startup on the same condition. On a schema reload it
  prints the error and keeps serving the last good schema, as it does today
  for a failed push.
- The missing-terminal errors keep their own codes, messages and hints from
  #159.
- With a terminal, drizzle-kit still asks its questions.

## Non-goals

- `applyMigrations` (`drizzle-kit migrate`): it already exits 1 on error.
- Hints that suggest a fix. The failure has many causes. drizzle-kit's own
  output, forwarded just above the message, says which. If the error points
  at a generated schema file, that's a Manguito code-generation bug (like
  #96), not something the user fixes in their schemas.

**Anti-goal:** failing a run that succeeded. A clean `generate` or `push`
writes nothing to stderr (measured above), but Node itself can write warnings
there (`(node:123) [DEP0040] DeprecationWarning: …`). Those must not fail the
run.

## Approaches

- **A. Treat any error drizzle-kit prints as a failure (chosen).** Read
  drizzle-kit's stderr in every mode, and fail if a line starts like a printed
  error. It covers broken and throwing schemas. It also covers anything else
  drizzle-kit catches and swallows, such as a corrupt `meta/_journal.json` or
  a push statement that fails partway. The risk is a future drizzle-kit
  printing an error-shaped line on success. That fails loudly, which is the
  safe direction.
- **B. Watch only for "Transform failed".** #161's first suggestion. A schema
  that throws on load still passes silently, and the check would be blind
  whenever Manguito has a terminal. Rejected.
- **C. Load `schema.ts` ourselves before running drizzle-kit.** It works in
  every mode but catches only schema errors. It would also add a second
  TypeScript loader to the db package that could disagree with drizzle-kit's
  (tsx). Rejected.

## Design

### Reading stderr in every mode

`runDrizzleKit` in [`packages/db/src/migrations/index.ts`](../../../packages/db/src/migrations/index.ts)
changes its stdio:

- With a terminal (`hasTerminal`): `['inherit', 'inherit', 'pipe']`. stdin and
  stdout stay inherited, so drizzle-kit can still ask its questions (measured
  above). stderr is forwarded to `process.stderr` as it arrives.
- Without a terminal: `['ignore', 'pipe', 'pipe']`, as today.

### Detection

A line on drizzle-kit's **stderr** fails the run if it starts with an error
name: `Error`, a name ending in `Error` (`TypeError`, `AggregateError`), or
pg's lowercase `error`, followed by `:`, a space, `[`, `]` or the end of the
line, optionally after a leading `[`. Node prints an error with no message as
a bare `Error` line and one with no stack as `[Error: msg]`; the
pre-PR `/code-review` found these shapes. pg-protocol's
`DatabaseError` is named `error`, so when a push statement fails (for example
a type change the existing data can't be cast to), drizzle-kit prints
`error: column "title" cannot be cast automatically to type integer` and exits
0. The final review found this case, and a test reproduced it. Node prints coded errors as
`Error [ERR_X]: …`. Lines that don't count:

- `(node:123) [DEP0040] DeprecationWarning: …`: it doesn't start with an error
  name.
- esbuild's `…/schema.ts:2:49: ERROR: …`: the error name isn't at the start of
  the line.

The check works on whole lines, so a line split across chunks is still found.
stdout isn't checked. drizzle-kit writes its own messages there with
`console.log`, and a schema name or migration name could contain `Error`.

### Precedence

When a run matches more than one rule, the first match below wins:

1. The no-TTY error (`DRIZZLE_NO_TTY`, either stream, as today) →
   `MIGRATION_NEEDS_TERMINAL` / `PUSH_NEEDS_TERMINAL`. Its line also starts
   with `Error:`, so it has to be checked first.
2. An error line on stderr → the new error below.
3. A non-zero exit → today's `drizzle-kit <cmd> exited with status N`.

### The error

The db functions throw, as `runDrizzleKit` already does for the no-TTY error.
This is a CLI lifecycle guard ([ADR 0001](../../adr/0001-throw-vs-result-boundary.md)).
There is one new exported code for both commands, `DRIZZLE_KIT_FAILED`. The
message names the command and quotes the first error line, without
drizzle-kit's stack:

- `DRIZZLE_KIT_FAILED: drizzle-kit generate reported an error. Its output is above. First error: Error: Transform failed with 1 error:`
- `DRIZZLE_KIT_FAILED: drizzle-kit push reported an error, and the database may be partly changed. Its output is above. First error: …`
  The failing statement may come after others were applied. This wasn't
  measured, so the message says "may".

The plan pins this wording. The code, the quoted first error line and push's
warning about a partly changed database are fixed.

### CLI

- `migrate` and `migrate --dry-run`: `withTerminalCheck` (`commands/migrate.ts`)
  also catches `DRIZZLE_KIT_FAILED`. It prints the message with
  `printGuidedError` and no hint, then exits 1. Any other error is rethrown, as
  today.
- `dev` startup: the try/catch around `runDevMigration` does the same and exits 1.
- `dev` reload (`onSchemaFileChange`): it prints the message with
  `printGuidedError` and returns without exiting. Today the reload prints
  `⚠ drizzle-kit push failed: …` for any other error and keeps serving; that
  still applies to the non-zero-exit failures.

### Tests

Each test names the mutation it must fail against. Check that each fails under
its mutation (PLAN-QUALITY rule 1).

1. **Syntax error, generate** (db integration, real drizzle-kit, no terminal):
   `generateMigration` throws `DRIZZLE_KIT_FAILED`. The message contains
   `Transform failed`, and the migrations folder is unchanged. *Mutation:*
   today's code, which trusts exit 0.
2. **Schema that throws on load, generate**: it throws `DRIZZLE_KIT_FAILED`
   containing `boom`. *Mutation:* watching only for `Transform failed`
   (approach B).
3. **Dry run**: `previewMigration` on the syntax-error schema throws
   `DRIZZLE_KIT_FAILED`. *Mutation:* `previewMigration` stops going through
   the detecting path.
4. **Push** (db integration, a dedicated test database, as
   `push-no-terminal.integration.test.ts` does): a syntax-error schema makes
   `runDevMigration` throw `DRIZZLE_KIT_FAILED`, and the message contains
   `may be partly changed`. *Mutation:* detection only in `runGenerate`.
5. **Line rule** (unit, `runDrizzleKit` with a mocked `spawn`, as
   `run-drizzle-kit.test.ts` does):
   - A `DeprecationWarning` line on stderr and exit 0 resolve. *Mutation:*
     any stderr output fails.
   - `Error: boom`, split across two stderr chunks, rejects. *Mutation:* each
     chunk checked on its own.
   - `Error: boom` on **stdout** resolves. *Mutation:* checking stdout too.
6. **Precedence**: the existing no-TTY tests assert the exact
   `MIGRATION_NEEDS_TERMINAL` / `PUSH_NEEDS_TERMINAL` messages. They must stay
   green unchanged. *Mutation:* the error-line rule checked before the no-TTY
   rule.
7. **With a terminal** (cli end-to-end under `script`, as
   `migrate-terminal.test.ts` does): a syntax-error schema makes
   `generateMigration` reject with `DRIZZLE_KIT_FAILED`. *Mutation:* stderr
   still inherited when there is a terminal. The existing terminal test,
   where the rename question is answered and the migration written, must
   stay green. It proves that piping stderr doesn't block the question.
8. **CLI** (`migrate.test.ts`, `dev.test.ts`, mocking the db function):
   - `migrate` and `--dry-run` print the message and exit 1. *Mutation:* the
     error left uncaught.
   - `dev` startup exits 1.
   - `dev` reload prints the message and keeps running. *Mutation:* a reload
     that exits.

The existing valid-run tests, such as "a rename that keeps its column returns
`[]`", must stay green. They guard against a clean run being failed.

### Docs and changesets

- [`docs/v2/backlog.md`](../../v2/backlog.md): delete the item. The PR closes #161.
- Changesets:
  - `@bobbykim/manguito-cms-db` patch: `generateMigration`, `previewMigration`
    and `runDevMigration` throw `DRIZZLE_KIT_FAILED` when drizzle-kit prints an
    error and exits 0. The code is exported.
  - `@bobbykim/manguito-cms-cli` patch: `migrate`, `migrate --dry-run` and
    `dev` report it and exit 1.

## Left to the builder

- The exact regular expression, within the line rule above.
- Whether the line watch is a new helper or `createOutputWatch` grown to take
  a predicate.
- Test fixtures and helpers, within the mutations above.
