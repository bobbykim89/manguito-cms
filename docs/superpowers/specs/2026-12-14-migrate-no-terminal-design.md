# Fail, don't succeed silently, when drizzle-kit can't ask without a terminal

**Status:** Approved and implemented (branch fix/migrate-no-terminal). The push message names data-loss questions too: the final review found drizzle-kit push asks "Do you still want to push changes?" through the same prompt.
**Size:** Small change. Was the first item in [the v2 backlog](../../v2/backlog.md) §1, removed when this shipped.

## Why

`manguito migrate` run from CI or a script can report success while the
database and the schema disagree. When a table both loses and gains a column
(or tables are both dropped and created), `drizzle-kit generate` has to ask
"rename or create?". Without a terminal it can't ask: it prints an error,
**exits 0**, and writes no migration. `runGenerate` in
[`packages/db/src/migrations/index.ts`](../../../packages/db/src/migrations/index.ts)
trusts that exit code and only counts new `.sql` files, so `migrate` prints
"No new migration files generated", applies nothing, and exits 0.
`migrate --dry-run` goes through the same `runGenerate` (via
`previewMigration`) and reports "No new migration would be generated".

This is the only known path where Manguito reports success over a database
that doesn't match the schema. The user guide currently documents it as a
limitation ([`schema-versioning.md`, "Renaming a field"](../../schema-versioning.md#renaming-a-field)).

## What drizzle-kit does, measured

Measured on drizzle-kit 0.31.10 (the installed version), 2026-12-14, with a
`posts` table whose `title` column was renamed to `headline`:

- `drizzle-kit generate </dev/null` with stdout and stderr redirected:
  exit code **0**, no file written. stdout carries only `Reading config file
  '…'`. stderr carries
  `Error: Interactive prompts require a TTY terminal (process.stdin.isTTY or
  process.stdout.isTTY is false). This can happen when running in CI, piped
  input, or non-interactive shells.` followed by a stack trace.
- The check that produces it is drizzle-kit's prompt renderer (`render10` in
  `bin.cjs`): it rejects when `!process.stdin.isTTY || !process.stdout.isTTY`.
  So drizzle-kit can prompt only when **both** of its stdin and stdout are a
  terminal.
- The same run under a pseudo-terminal (`script -qec "drizzle-kit generate …"
  /dev/null`, answering the prompt with Enter) writes the migration. A
  no-terminal run afterwards prints "No schema changes, nothing to migrate" and
  exits 0 with no error.

## Goals

- `manguito migrate` and `manguito migrate --dry-run` exit 1 with an
  actionable message when drizzle-kit needed to ask and couldn't.
- `manguito dev`'s `drizzle-kit push` (`runDevMigration`) fails the same way
  when run without a terminal.
- With a terminal, behaviour stays as it is: drizzle-kit asks its question.

## Non-goals

- A flag or setting that answers the question without a terminal (decided:
  fail with instructions only).
- Predicting the question from Manguito's own diff of the schema against the
  newest snapshot, or naming the table and columns in the message (approach B,
  not chosen).
- Changes to `applyMigrations` (`drizzle-kit migrate` never prompts).

**Anti-goal:** guessing an answer. Answering "create" to a real rename drops
the old column and its data.

## Approaches

- **A. Watch for drizzle-kit's own error (chosen).** When Manguito has no
  terminal, run drizzle-kit with its output piped through Manguito, forwarded
  as it arrives, and fail if it contains drizzle-kit's no-TTY error. It catches
  everything drizzle-kit would ask about, because drizzle-kit decides. It
  depends on the error's wording; a test against the installed drizzle-kit pins
  it, so a wording change fails CI instead of reopening the silent no-op.
- **B. Predict the question ourselves.** Compare the newest snapshot in
  `migrations/meta/` with the new schema and fail on a table that loses and
  gains columns. It could name the fields, but it reimplements drizzle-kit's
  rename rules, misses enums, sequences and views, and can drift silently on
  an upgrade. Rejected.

## Design

### When to pipe

Manguito pipes drizzle-kit's output only when it has no terminal itself:
`!process.stdin.isTTY || !process.stdout.isTTY`, the same test drizzle-kit
applies. In that case drizzle-kit can't prompt whatever Manguito does, so
piping changes nothing about what it does. With a terminal, drizzle-kit keeps
inheriting stdio exactly as today (`execSync(…, { stdio: 'inherit' })` in
`runGenerate` and `runDevMigration`), so its prompts, colours and spinner are
unaffected.

### Detection

In piped mode, forward drizzle-kit's stdout and stderr to Manguito's own
stdout and stderr as they arrive, and keep enough of each to search. If either
contains `Interactive prompts require a TTY terminal`, the run failed, whatever
the exit code. A non-zero exit code still fails as it does today.

The sentinel string is one exported constant in db, so the pinning test and
the detector read the same value.

### The error

The db functions throw (ADR [0001](../../adr/0001-throw-vs-result-boundary.md):
a CLI lifecycle guard that must stop and tell the developer, like
`SEEDER_ROLE_IN_USE`). The message starts with a code, as the seeder's do:

- From `runGenerate` (so `generateMigration` and `previewMigration`):
  `MIGRATION_NEEDS_TERMINAL: drizzle-kit needs to ask whether a column or table
  was renamed, and there is no terminal to ask in. No migration was written.`
- From `runDevMigration`:
  `PUSH_NEEDS_TERMINAL: drizzle-kit push needs to ask whether a column or table
  was renamed, and there is no terminal to ask in. The database was not
  changed.`

The CLI catches it and prints it with `printGuidedError`, then exits 1:

- `migrate` and `migrate --dry-run`: the db message, with the hint
  `If you renamed a field, declare its "column" as the name it had before.
  Otherwise run \`manguito migrate\` once in a terminal, answer the question,
  and commit the migration it writes.`
- `dev`: startup exits 1 with the db message and the hint `Run \`manguito dev\`
  in a terminal.` A reload keeps today's behaviour for a failed push (it prints
  and keeps serving the last good schema), with the same message.

Exact wording is the builder's to polish; the two fixes in the `migrate` hint
are not.

### Tests

AGENTS.md requires a test proving each suggested fix clears the error.

1. **Pin and detect** (db, real drizzle-kit, no database needed for
   `generate`): a rename without a terminal makes `generateMigration` throw
   `MIGRATION_NEEDS_TERMINAL` and leaves the migrations folder unchanged.
   *Mutation rejected:* `runGenerate` that trusts the exit code (today's
   code); a detector matching a string drizzle-kit doesn't print.
2. **Dry run**: the same for `previewMigration`. *Mutation:* detection added
   to `generateMigration`'s path only.
3. **Fix 1, declare `column`**: the same rename with the column name kept
   generates without error. At the CLI level if the test harness allows,
   through a Manguito schema with `column` declared; otherwise at the db level
   with the drizzle column name unchanged, and the plan says which. *Mutation:*
   a detector that fails every no-terminal run.
4. **Fix 2, run once in a terminal**: answer the prompt under `script`, then a
   no-terminal run passes and writes nothing. *Mutation:* same as 3. `script`
   is util-linux, present on the CI runner (`ubuntu-latest`); the plan checks
   that.
5. **Push** (db integration, test database): a rename pushed without a
   terminal throws `PUSH_NEEDS_TERMINAL` and leaves the table's columns as
   they were. *Mutation:* detection only in `runGenerate`.
6. **CLI**: `migrate`, `migrate --dry-run` and `dev` startup print the message
   and hint and exit 1 when the db function throws the coded error. *Mutation:*
   an uncaught throw (a stack trace, no hint).

### Docs and changesets

- [`docs/schema-versioning.md`, "Renaming a field"](../../schema-versioning.md#renaming-a-field):
  replace "writes **no migration**, and still exits successfully" with the new
  behaviour and its two fixes.
- [`docs/v2/backlog.md`](../../v2/backlog.md): delete the item, and its line in
  [`docs/v2/schema-versioning.md`, "Deferred"](../../v2/schema-versioning.md#deferred).
- Changesets: `@bobbykim/manguito-cms-db` patch (the three functions now throw
  instead of returning as if nothing were needed) and
  `@bobbykim/manguito-cms-cli` patch (`migrate` and `dev` report it and exit 1).

## Left to the builder

- How to spawn and forward (for example `spawn` with piped stdio), as long as
  output still appears as it arrives and the terminal path keeps inheriting.
- Whether drizzle-kit's stack trace is forwarded as-is or trimmed.
- Test placement and helpers, within the mutations above.
