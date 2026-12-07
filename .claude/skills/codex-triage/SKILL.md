---
name: codex-triage
description: After a pull request is open, wait for Codex's GitHub review, then sort each Codex finding as real, noise or pre-existing. Show the maintainer one table and wait for their yes before pushing fixes, replying on threads, resolving threads, filing issues or asking Codex to re-review.
---

# Codex Triage

Codex (`chatgpt-codex-connector`) reviews every pull request in this repo and follows the `## Review guidelines` in AGENTS.md. It is a second opinion from another model. Your job is to decide what each finding is worth.

Codex's priority badge and its confidence count for nothing here. A finding is worth only what the code shows.

The argument is a PR number. Without one, use the current branch's PR: `gh pr view --json number -q .number`.

Two identity facts:

- REST reports the bot as `chatgpt-codex-connector[bot]`, and GraphQL reports it as `chatgpt-codex-connector`. Always match the prefix `chatgpt-codex-connector`. An exact match on either form finds nothing in the other API, and that would make the review look clean.
- `{owner}` and `{repo}` below are filled in by `gh` from the current repository. Type them literally.

## 1. Wait until the review covers the head commit

```bash
HEAD=$(gh pr view $PR --json headRefOid -q .headRefOid)
gh api "repos/{owner}/{repo}/issues/$PR/comments" --paginate \
  --jq '.[] | select(.user.login|startswith("chatgpt-codex-connector")) | .body' \
| grep -o 'codex-review-state:v1 {.*} -->' | tail -1 \
| sed 's/^codex-review-state:v1 //; s/ -->$//' \
| jq -r --arg h "$HEAD" 'if .code_review.status=="completed" and .code_review.commit_sha==$h then "complete" else "pending" end'
```

- **`complete`**: go on to step 2.
- **`pending`, or empty output** (no summary comment yet): wait. Use the Monitor tool with an until-loop that re-runs the command about every 60 seconds and stops at `complete`. Give up after 30 minutes, and tell the maintainer the review never finished.
- **A summary that shows "completed" for an older SHA** is a stale review: keep waiting. Codex does not re-review on push. If the head moved after the review and nobody asked for a re-review, tell the maintainer rather than waiting out the timeout.

## 2. Collect the findings

```bash
gh api graphql -F o='{owner}' -F n='{repo}' -F p=$PR -f query='query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){reviewThreads(first:100){nodes{id isResolved path line comments(first:20){nodes{author{login} body url}}}}}}}' \
  --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved|not) | select(.comments.nodes[0].author.login|startswith("chatgpt-codex-connector"))]'
```

Each element is one finding. The first comment is Codex's claim, and later comments are replies already on the thread.

If the list is empty and the summary's `has_any_findings` is false, report that Codex found nothing and stop. If the list is empty but `has_unresolved_findings` is true, the findings are somewhere this query doesn't reach. Look at `gh pr view $PR --comments` and the review bodies (`gh api "repos/{owner}/{repo}/pulls/$PR/reviews"`) before you report.

## 3. Sort each finding

Read the cited file at the PR's head, not just the diff hunk. Then give the finding exactly one verdict:

- **real**: you can state the concrete failure (input, then wrong result), or the diff breaks a rule in AGENTS.md. Check the claim against the code yourself; Codex quoting a rule is not enough.
- **noise**: the claim is false against the code, speculative with no failure you can state, a style matter the linter owns, or a choice recorded in an ADR that the diff doesn't contradict.
- **pre-existing**: real, but the faulty lines are not changed by this PR (`gh pr diff $PR`). It becomes a follow-up issue, not a fix here.

Every verdict carries a one-line reason that cites a file and line, an AGENTS.md rule or an ADR. "Codex is right" or "looks fine" is not a reason. If you cannot decide without guessing, say so in the table and mark it **real** with the action "investigate". Never dismiss a finding because you are unsure.

## 4. Ask once

Show the maintainer one table:

| # | file:line | Codex's claim (one line) | Verdict | Reason | Planned action |
|---|---|---|---|---|---|

The planned action for each verdict:

- **real**: the fix in one line.
- **noise**: the reply you'll post.
- **pre-existing**: the issue title you'll file.

Then ask whether to go ahead. Wait for an explicit yes.

Until that yes, nothing leaves this machine: no commit push, no thread reply, no resolve, no `gh issue create`, no `@codex review`. The maintainer can approve some rows and change others. Do exactly what they approved.

## 5. Act on the yes

1. **Fixes.** One conventional commit per real finding, or one per related group, with the commit trailer the session requires. Add a changeset if a published package changes (AGENTS.md "Workflow and CI"). Run the gates before pushing: `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`. A red gate stops this step: report it, and don't push.
2. **Push** the branch.
3. **Issues.** File each pre-existing finding with `gh issue create`. Name the PR and link the Codex comment URL.
4. **Replies.** Reply on every thread:

   ```bash
   gh api graphql -F id="$THREAD_ID" -F b="$BODY" -f query='mutation($id:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$b}){comment{url}}}'
   ```

   - **real**: "Fixed in <sha>: <what changed>."
   - **noise**: "Not changing this: <reason>."
   - **pre-existing**: "Real, but predates this PR. Tracked in #<n>."

5. **Resolve** the noise and pre-existing threads:

   ```bash
   gh api graphql -F id="$THREAD_ID" -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}'
   ```

   Leave the real ones open for Codex's re-review to confirm.

## 6. One re-review

If you pushed fixes, comment `gh pr comment $PR --body "@codex review"`. Wait as in step 1; the head SHA is now your fix commit. Then sort the new findings with steps 2–5, including the single ask.

After this round, resolve any real thread that the re-review no longer raises. Do not request another re-review in this run. Report what is still open, and let the maintainer decide.

## Report

End with:

- the counts by verdict, and what was pushed (SHAs);
- the issues filed;
- the threads replied to and resolved;
- anything left open.

If a finding showed a gap in AGENTS.md's Review guidelines (Codex flagged noise, or missed something a rule should catch), propose the wording change. Don't make it in this run.
