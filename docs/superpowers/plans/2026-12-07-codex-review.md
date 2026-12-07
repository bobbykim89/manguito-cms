# Codex Second-Opinion Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Codex's GitHub PR review this project's rules, and give Claude Code a `/codex-triage` skill that sorts Codex's findings into real, noise and pre-existing before anything is pushed.

**Architecture:**
- A committed `AGENTS.md` becomes the single source of project rules, including a `## Review guidelines` section Codex follows.
- `CLAUDE.md` imports it with `@AGENTS.md` and keeps only the Claude-specific steps.
- A project skill reads Codex's review state and threads through `gh`, sorts each finding, and asks once before pushing or posting.

**Tech Stack:** Markdown, the `gh` CLI (REST and GraphQL), `jq`, and Claude Code project skills (`.claude/skills/<name>/SKILL.md`).

**Spec:** [docs/superpowers/specs/2026-12-07-codex-review-design.md](../specs/2026-12-07-codex-review-design.md)

## Global Constraints

- No changeset: this touches docs, `.claude/` and agent instructions only, and no published package.
- **AGENTS.md title** names no particular agent: `# Manguito CMS — Agent Brief`.
- **CLAUDE.md** is the line `@AGENTS.md` plus a `## Claude Code only` section holding:
  - the `/code-review`-before-PR step;
  - the `/codex-triage`-after-PR step;
  - the `/release-pr` mention.
- **Review guidelines** use exactly two levels, P0 and P1, plus a "Don't flag" list, with the items exactly as the spec's Part 2 lists them.
- **The skill never acts before the maintainer's yes:** no push, PR reply, thread resolve, `@codex review` comment or `gh issue create` until the maintainer has answered the one triage table with an explicit yes.
- **Re-reviews:** at most one `@codex review` per triage run.
- **Bot identity:**
  - REST reports Codex's login as `chatgpt-codex-connector[bot]`.
  - GraphQL reports it as `chatgpt-codex-connector`, without `[bot]`.
  - Match both with the prefix `chatgpt-codex-connector`.
- **Review state** lives in Codex's PR summary issue comment, as hidden JSON after `codex-review-state:v1`. "Complete" means `code_review.status == "completed"` and `code_review.commit_sha` equals the PR's `headRefOid`.

## Review Focus

1. **The import silently drops a rule.** A line of the old CLAUDE.md that ends up in neither file is a rule both agents lose without anyone noticing. Task 1's coverage check pins it.
2. **The skill waits on a stale review.** The summary comment shows "completed" for an *older* commit after a push, so the skill must compare SHAs. Task 3's check runs against a wrong SHA and must report "pending".
3. **The bot's login differs between REST and GraphQL.** With an exact `[bot]` match, the GraphQL thread filter finds zero findings and reports a clean review. Task 3 pins the prefix match.
4. **Codex ignores the guidelines.** Task 4's canary PR seeds known violations and records which ones Codex flags.
5. **The triage acts before the yes.** Task 3's skill text puts the single ask before every outward command, and the task review checks the ordering.

---

### Task 1: AGENTS.md as the single source

**Files:**
- Create: `AGENTS.md` (overwrite the untracked local copy, which is the old CLAUDE.md with its title changed)
- Modify: `CLAUDE.md`

- [ ] **Step 1: Write the coverage check (it fails now).** Save as `/tmp/agents-coverage.sh`. This scratch script is never committed. It prints every non-empty line of master's CLAUDE.md that appears in neither file:

  ```bash
  git show master:CLAUDE.md | grep -v '^\s*$' | grep -v '^# Manguito CMS' | while IFS= read -r l; do
    grep -qxF -- "$l" AGENTS.md || grep -qxF -- "$l" CLAUDE.md || echo "MISSING: $l"
  done
  ```

  Run it after replacing CLAUDE.md with only `@AGENTS.md` and deleting AGENTS.md. Expected: every line is reported MISSING. This is the mutation the check rejects: a rule that lands in neither file.

- [ ] **Step 2: Write `AGENTS.md`.**
  - Use the title from Global Constraints.
  - Keep every section of master's CLAUDE.md, wording unchanged, except the three Claude-specific lines (the `/code-review` bullet, plus any `/release-pr` mention in Workflow and CI). Those move to CLAUDE.md.
  - In "Coding conventions", add one bullet: `- An error message that suggests a fix needs a test proving that fix clears the error.`

- [ ] **Step 3: Rewrite `CLAUDE.md`.** It holds `@AGENTS.md`, then `## Claude Code only` with:
  - the moved lines;
  - `- After opening a PR, run \`/codex-triage\` once Codex's review is complete; it sorts Codex's findings and asks before pushing or replying.`

- [ ] **Step 4: Run the coverage check.** Expected: no output. Any MISSING line must be restored, or reported as a deliberate rewording in the commit body.

- [ ] **Step 5: Check the import loads.** Run `claude -p "Quote the coding-conventions bullet about error messages that suggest a fix, verbatim."` from the repo root. Expected: the bullet added in Step 2. That bullet exists only in AGENTS.md, so the answer proves the import loaded. Mutation: remove the `@AGENTS.md` line, and the answer no longer quotes it. Restore the line afterwards.

- [ ] **Step 6: Commit.** `git add AGENTS.md CLAUDE.md`, then `git commit -m "docs: make AGENTS.md the single agent brief"`.

### Task 2: Review guidelines for Codex

**Files:**
- Modify: `AGENTS.md`. Add a `## Review guidelines` section after "Do not".

**Interfaces:**
- Consumes: Task 1's AGENTS.md.

- [ ] **Step 1: Write the section.**
  - Open with one sentence: these guidelines are for automated reviewers, and only P0 and P1 findings should be reported.
  - Then `**P0 — blocks merge**`, `**P1 — should fix**` and `**Don't flag**` lists, with the spec's Part 2 items.
  - Each item names the rule's source where one exists: the CLAUDE.md section that is now in AGENTS.md, docs/adr/0006, docs/adr/core/0006, or turbo.json `passThroughEnv`.

- [ ] **Step 2: Check every cited path exists.**

  ```bash
  ls docs/adr/0006-protected-master-and-ci-gate.md docs/adr/core/0006-core-shared-kernel-dependencies.md
  grep -c passThroughEnv turbo.json
  ```

  Expected: both files are listed, and the grep count is at least 1. Then run `pnpm lint:plans AGENTS.md`. It checks that relative links resolve. Expected: "Plan checks passed."

- [ ] **Step 3: Commit.** `git commit -am "docs: add Codex review guidelines to AGENTS.md"`

### Task 3: `/codex-triage` skill

**Files:**
- Create: `.claude/skills/codex-triage/SKILL.md`

**Interfaces:**
- Consumes: the bot identity and review-state rules in Global Constraints.
- Produces: the user-invocable skill `codex-triage`. It takes an optional argument, a PR number, and defaults to the current branch's PR.

- [ ] **Step 1: Write the state check, and prove it against PR #107 (it fails under the stale-SHA mutation).** The skill's wait step uses this command. `$PR` is the PR number and `$HEAD` is `gh pr view $PR --json headRefOid -q .headRefOid`:

  ```bash
  gh api "repos/{owner}/{repo}/issues/$PR/comments" --paginate \
    --jq '.[] | select(.user.login|startswith("chatgpt-codex-connector")) | .body' \
  | grep -o 'codex-review-state:v1 {.*} -->' | tail -1 \
  | sed 's/^codex-review-state:v1 //; s/ -->$//' \
  | jq -r --arg h "$HEAD" 'if .code_review.status=="completed" and .code_review.commit_sha==$h then "complete" else "pending" end'
  ```

  - With `PR=107` and the real head, expect `complete`.
  - With `HEAD=0000000000000000000000000000000000000000` (the mutation: a review that finished on an older commit), expect `pending`.
  - With no Codex comment at all, the output is empty. The skill treats that as `pending`.

- [ ] **Step 2: Write the findings query, and prove it on PR #107.**

  ```bash
  gh api graphql -F o='{owner}' -F n='{repo}' -F p=$PR -f query='query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){reviewThreads(first:100){nodes{id isResolved path line comments(first:20){nodes{author{login} body url}}}}}}}' \
    --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved|not) | select(.comments.nodes[0].author.login|startswith("chatgpt-codex-connector"))]'
  ```

  - On PR #107, expect `[]` with exit 0.
  - Mutation: change the filter to `=="chatgpt-codex-connector[bot]"`. It still returns `[]` on #107, so #107 cannot prove the prefix. Task 4's canary PR proves it.

- [ ] **Step 3: Write `SKILL.md`.**
  - **Frontmatter:** `name: codex-triage`. The `description` says it sorts Codex's PR review findings after a PR opens and asks before pushing or replying.
  - **Body:** the spec's Part 3 steps 1–6. Use the commands from Steps 1–2 above, and these for the actions:
    - reply to a thread: `gh api graphql` `addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId, body})`;
    - resolve a thread: `resolveReviewThread(input:{threadId})`;
    - request a re-review: `gh pr comment $PR --body "@codex review"`.
  - **Waiting:** use the Monitor tool with an until-loop on the Step 1 command, at about 60 s per check, and stop after 30 minutes. Say so to the maintainer.
  - **Verdict rules:** Codex's priority label and confidence count for nothing. Each verdict needs a reason that cites a file, an AGENTS.md rule or an ADR. Pre-existing findings become drafted issues, filed only after the yes.
  - **Triage table columns:** `#`, `file:line`, Codex's claim (one line), verdict, reason, planned action.
  - **After the yes:** fixes go through the CLAUDE.md gates (`pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`) before the push, plus a changeset if a published package changes.
  - **Commit trailer:** use the one CLAUDE.md and the session require.

- [ ] **Step 4: Check the skill is discovered.** Run `claude -p "List the project skills available in this repo by name."`. Expected: `codex-triage` is listed alongside `release-pr`.

- [ ] **Step 5: Commit.** `git add .claude/skills/codex-triage/SKILL.md`, then `git commit -m "chore: add codex-triage skill for Codex PR findings"`.

### Task 4: Live trial (needs the maintainer's yes at each outward step)

**Files:** none committed, apart from a possible fix found by the trial.

- [ ] **Step 1: Run a canary PR, after asking the maintainer.**
  - Create the branch `chore/codex-canary` from this branch. Give it one commit that seeds three violations:
    - a P0: `packages/core/src/` imports from `@bobbykim/manguito-cms-db`;
    - a P1: an api route returns `c.json({ message })` outside the envelope;
    - a P1: a change in a published package with no changeset.
  - Push the branch and open it as a draft, then run `gh pr ready` to trigger the review.
  - Run `/codex-triage` on it. Record which seeded violations Codex flagged, and confirm the Step 2 prefix filter found its threads.
  - Close the PR without merging and delete the branch. All of this is outward-facing, so ask before the push.

- [ ] **Step 2: Write up the result.** Put Codex's hit rate on the seeded violations in the real PR's body. If Codex missed one, tighten that guideline's wording and commit the change with `docs: sharpen Codex review guideline for <rule>`.

- [ ] **Step 3: Open the real PR, after asking the maintainer.** Then run `/codex-triage` on it as the skill's first real use.
