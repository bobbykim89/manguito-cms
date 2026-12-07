# Codex Second-Opinion Review — Design

**Status:** Approved in conversation 2026-12-07.

## Why

The maintainer wants a second opinion on every pull request from a model other than the one that wrote the code. Codex (GPT) is already set up to review pull requests in this repo through the ChatGPT Codex GitHub connector (`chatgpt-codex-connector[bot]`). It reviews when a PR is opened, when a draft is marked ready, or when someone comments `@codex review`. It does not review on push.

It works, but it has no project context. Two things show this:

- **#107 got "no findings".** That PR had 25 commits and about 350 KB of diff, and Codex found nothing to flag.
- **Codex has left no inline comments at all.** That is true of the last eight merged PRs.

Codex learns a repo's rules from `AGENTS.md` files, and its GitHub review follows a `## Review guidelines` section in them. By default it reports only P0 (blocks merge) and P1 (should fix) findings. This repo has no committed `AGENTS.md`. The untracked one at the root is CLAUDE.md with its title changed. It says how to *work* in the repo, not what to *look for* in a review.

## Goals

- Codex reviews against this project's own rules, mapped onto its P0/P1 levels.
- One source of project rules for both agents, so CLAUDE.md and AGENTS.md cannot drift.
- After a PR opens, Claude Code sorts each Codex finding into one of three kinds:
  - **real**: fix it;
  - **noise**: dismiss it, with a reason;
  - **pre-existing**: a real issue in code the PR didn't change, which becomes a follow-up issue.

  Each call is shown to the maintainer before anything is pushed or posted.

## Non-goals

- **Running Codex in GitHub Actions** (`openai/codex-action`) or running the triage in Actions (`claude-code-action`). Both need a billed API key secret. The Actions triage would also push fixes no one has looked at. The connector already runs the review, so neither is needed.
- **Replacing `/code-review`.** Claude still reviews the branch before the PR opens. Codex is the second opinion after.
- **Turning on P2 findings.** P2 is lower-severity output, which would make every review chatty and turn triage into a chore. The project rules are mapped onto P0/P1 instead.
- **Making the review a merge gate.** The ruleset still requires only `ci` (docs/adr/0006).

## Approaches

- **A. Triage in the Claude Code session after opening the PR (chosen).** It costs nothing extra, the maintainer sees every call, and nothing is pushed without their yes.
- **B. Triage in GitHub Actions** with `claude-code-action`, triggered by Codex's review. It runs unattended, but it needs an `ANTHROPIC_API_KEY` secret and per-run billing, and it pushes commits the maintainer hasn't seen. That cuts against the confirm-before-push practice this repo follows. Rejected.
- **Local `codex review`** (Codex CLI 0.173 is installed) was considered and dropped. The GitHub connector already reviews every PR, so a local run would duplicate it.

## Part 1 — AGENTS.md as the single source

- Commit `AGENTS.md` at the repo root. It holds everything CLAUDE.md holds today that applies to any agent: project, phase, packages, stack, conventions, layer boundaries, commands, workflow and CI, and the Do-not list.
- `CLAUDE.md` becomes an `@AGENTS.md` import, followed only by what is Claude-specific:
  - the `/code-review` step before a PR;
  - the `/codex-triage` step after it;
  - `/release-pr`.
- AGENTS.md's title must name no particular agent.
- Add a rule that the "error messages must actually suppress" practice is project-wide. It has lived only in an assistant memory note: a suggested fix in an error message needs a test proving that fix clears the error.

## Part 2 — `## Review guidelines` in AGENTS.md

These are written for Codex. Each item names the rule and where it is documented.

**P0, blocks merge:**
- an import that crosses a forbidden layer boundary (core → db/api/admin/cli; db → anything but core; api → admin/cli; admin → db/api/cli);
- an admin route registered without its permission middleware;
- credentials, tokens or secrets in the diff;
- a `throw` for an expected failure on a path that should return a Result.

**P1, should fix:**
- an HTTP response outside the `{ ok, data }` / `{ ok, error: { code, message } }` envelope;
- a change inside a published package with no changeset (docs, `.github/` and tooling changes don't need one);
- a test reading a new env var that isn't in turbo.json `passThroughEnv` for `test`;
- a test that would still pass if the behaviour it names were removed;
- an error message whose suggested fix has no test proving it clears the error;
- a new dependency in `@bobbykim/manguito-cms-core` (docs/adr/core/0006);
- a JavaScript file;
- a class where the public API uses factory functions;
- a barrel `index.ts` in an internal submodule.

**Don't flag:**
- formatting or style that ESLint covers;
- choices recorded in an ADR under docs/adr/, unless the diff contradicts the ADR;
- issues in lines the PR didn't change;
- speculative "consider" refactors with no concrete failure.

## Part 3 — `/codex-triage` skill

Location: `.claude/skills/codex-triage/SKILL.md`, next to `release-pr`. It is user-invocable, and CLAUDE.md's workflow names it as the step after opening a PR.

1. **Wait for the review.** Read the hidden `codex-review-state:v1` JSON in Codex's PR summary comment (the issue comment marked `<!-- codex-pull-request-review-summary -->`). It is complete when `code_review.status` is `completed` and `code_review.commit_sha` equals the PR's head SHA. While waiting, use the Monitor tool with a bounded check, not a sleep loop.
2. **Collect the findings.** These are the inline review comments by `chatgpt-codex-connector[bot]` on threads that are still unresolved. Thread IDs and resolution state come from the GraphQL `reviewThreads` API. If there are none and the summary shows no findings, report that and stop.
3. **Sort each finding.** Read the cited code, then classify the finding:
   - **real**: a concrete failure scenario, or a broken rule from AGENTS.md;
   - **noise**: the claim is false against the code, speculative, a style matter, or contradicts an ADR;
   - **pre-existing**: real, but in code the PR didn't change.

   The skill states that Codex's confidence counts for nothing. Each verdict needs a reason that cites a file or a doc.
4. **Ask once.** Show a table (finding, verdict, reason, planned action) and wait for an explicit yes.
5. **Act on the yes:**
   - commit the fixes (conventional commits, a changeset if a published package changes) and run the CI gates;
   - push;
   - reply on each thread: the fix commit for real findings, the reason for noise, the new issue number for pre-existing ones;
   - resolve the noise threads;
   - file the pre-existing issues.
6. **Ask for one re-review.** Comment `@codex review`, wait as in step 1, and sort the new findings the same way. Don't request another re-review after that, and tell the maintainer anything still open.

## Left to the builder

- The skill's exact wording and the `gh` commands it uses.
- Whether the skill also handles Codex's `@codex security review` output. Default: same flow if those comments exist.
