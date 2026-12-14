# Cli

The `manguito` binary — the composition root that wires every package together and owns all side effects: scaffolding, codegen file output, the dev/build/start lifecycle, migrations, and CLI-only user governance. It is the only package that imports from all others. See [docs/adr/cli](../../docs/adr/cli) for the decisions that shape it.

## Language

### Lifecycle commands

**init**:
The scaffolding command that writes a working project (config, example schemas, roles/routes, env example) from bundled templates.
_Avoid_: new, scaffold, create

**dev**:
The watch-mode command — parses schemas, regenerates `.manguito/`, runs `drizzle-kit push`, mounts Vite on Hono, and hot-reloads on schema change.
_Avoid_: serve, watch, start (dev)

**build**:
The command that compiles the project to `dist/` (codegen + Vite + tsup). Touches no database; runnable on its own.
_Avoid_: compile, bundle

**migrate**:
The deploy command that builds first, generates and applies migrations, then seeds. Depends on build; build never depends on it.
_Avoid_: deploy, sync, push (prod)

**start**:
The production run command that serves `dist/`, after a startup migration-state check.
_Avoid_: serve, run

**validate**:
The read-only lint command — parses config and all schema/roles/routes files, exits non-zero on any error, writes nothing. It also checks the version model and rejects the same version errors as `build`.
_Avoid_: check, lint, verify

**types**:
Parses the schemas and writes `src/manguito-env.d.ts`, the generated declaration file that types programmatic resolvers' `ctx`, only when its content would change. Warns when `tsconfig.json` does not load the file. `dev` writes the same file; `validate` fails when it is stale.
_Avoid_: codegen, typegen, generate types

**version:diff**:
Compares the highest-numbered snapshot against the working schema and prints what `version:create` would freeze — fields added, renamed, tombstoned, or restored — or says plainly that nothing changed.
_Avoid_: compare, changelog

**version:create**:
Freezes the working schema as a new version: copies the four schema type folders into `schemas/versions/vN/`. `roles.json` and `routes.json` are excluded, since they live at the schema root rather than in a type folder. Core assembles every snapshot with *current's* roles and routes, because neither is versioned. Refuses when no column was added, renamed, tombstoned or restored since the last version. A change confined to paragraph, programmatic, many-to-many or enum definitions needs no new version, since none of them appear in a version's served contract. Otherwise it prints the change report and the live set the write commits you to (on a first run, also what happens to the URLs), confirms, writes to a `.vN.tmp` staging directory, and does one atomic rename into place, so a partial snapshot is impossible. `version:cut` is a hidden, deprecated alias that warns on stderr.
_Avoid_: cut (retired term), freeze (as command name), tag, release

**version:list**:
Read-only. Lists every live version oldest first, with its REST path and how many fields have been renamed, removed, added or restored since. The comparison is the same column-keyed one `version:diff` uses, against the working schema.
_Avoid_: status, versions

**version:retire**:
Deletes a version's snapshot. Computes the tombstones the retirement would orphan *before* deleting anything, and names the fields the caller must then delete — it does not edit schema files itself, because the CLI never edits a file the author maintains: it writes generated files (`.manguito/`, `dist/`, `src/manguito-env.d.ts`) and creates new ones (`init`'s scaffold, `version:create`'s snapshots).
_Avoid_: delete version, prune

### Orchestration concepts

**Composition root**:
The CLI's role as the single place where concrete dependencies are constructed and side effects happen.
_Avoid_: orchestrator, glue, wiring

**Command handler**:
The dependency-injected function (`run*`) holding a command's logic, kept separate from the `register*` Commander wiring so it can be tested with mock deps.
_Avoid_: action, controller

**PromptAdapter**:
The interface all interactive prompts go through, so handlers are testable without stdin or subprocess simulation.
_Avoid_: inquirer wrapper, prompter

**Guided error**:
A terminal error with an actionable hint, emitted only through `printGuidedError` — the single process-exit boundary.
_Avoid_: fatal, crash, abort

**Build-first contract**:
The rule that `migrate` always refreshes artifacts via `build` before generating migrations, gated by an mtime check.
_Avoid_: auto-build, prebuild

**Startup drift check**:
`start`'s migration-state inspection — block if the DB was never initialized, warn-and-continue if migrations are merely pending.
_Avoid_: health check, preflight

**Superuser**:
An admin user created out-of-band via `createsuperuser`, the dev first-run prompt, or `users:promote` — never through the admin panel. Governed by [[roles-schema-defined-only]].
_Avoid_: root, owner, first user

**Two-step retirement**:
Retiring a version and deleting the tombstones it orphans is always two separate steps, and neither order is valid: deleting a tombstone while its version is still live is `VERSION_COLUMN_MISSING` (the version exposes a column the union no longer has), and retiring while the tombstone remains is `ORPHANED_TOMBSTONE` (a retained column nothing exposes). There is no valid resting point between them, so `version:retire` deletes the snapshot and names the fields to delete next — it does not touch schema files itself.
_Avoid_: cleanup, garbage collection, cascade delete

**Highest-snapshot refusal**:
Why `version:retire` refuses the highest-numbered snapshot: the working schema's version is derived as highest + 1, so retiring the highest would renumber the working schema backwards onto an already-published version number, and a consumer pinned to it would silently receive a different contract. Creating a version first makes it retirable.
_Avoid_: latest-version protection, version pinning
