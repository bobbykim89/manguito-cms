---
name: codex-triage
description: After a pull request is open, wait for Codex's GitHub review, then sort each Codex finding as real, noise or pre-existing. Show the maintainer one table and wait for their yes before pushing fixes, replying on threads, resolving threads, filing issues or asking Codex to re-review.
---

# Codex Triage

Codex (`chatgpt-codex-connector`) reviews every pull request in this repo and follows the `## Review guidelines` in AGENTS.md. It is a second opinion from another model. Your job is to decide what each finding is worth. Codex's priority badge and confidence count for nothing here. A finding is worth only what the code shows.

The argument is a PR number. Without one, use the current branch's PR: `gh pr view --json number -q .number`.

Facts the commands below rely on:

- **Bot login.** REST reports the bot as `chatgpt-codex-connector[bot]`; GraphQL reports it as `chatgpt-codex-connector`. Always match the prefix `chatgpt-codex-connector`, and treat a missing author (a deleted account) as `""`. An exact match on either form finds nothing in the other API, and that would make the review look clean.
- **`{owner}` and `{repo}`.** `gh` fills these in, but only in the endpoint and in `-F` fields. Use `-F` for ids and numbers. Use `-f` for any text you write, such as reply bodies; `-F` would rewrite `{repo}` inside your text and read a value starting with `@` as a file.

## 1. Wait until the review covers the head commit

Codex doesn't review drafts. If `gh pr view $PR --json isDraft -q .isDraft` is `true`, tell the maintainer to mark the PR ready (`gh pr ready`) and stop. Don't wait.

Read the review state. Run it as one Bash call: shell variables don't carry over to the next call.

```bash
HEAD=$(gh pr view $PR --json headRefOid -q .headRefOid)
gh api "repos/{owner}/{repo}/issues/$PR/comments" --paginate --jq '.[] | {user: (.user.login // ""), at: .created_at, updated: .updated_at, body}' | jq -s . \
| jq -c --arg h "$HEAD" '
  ([.[] | select(.user|startswith("chatgpt-codex-connector"))]) as $codex
  | ([$codex[] | select(.body|test("codex-review-state:v1"))] | last) as $summary
  | (if $summary then ($summary.body | capture("codex-review-state:v1 (?<j>\\{.*\\}) -->").j | fromjson) else null end) as $s
  | ([.[] | select((.user|startswith("chatgpt-codex-connector")|not) and (.body|test("@codex review"))) | .at] | max) as $asked
  | ([$codex[] | select((.body|test("codex-review-state:v1"))|not)
      | select(($asked == null or .at > $asked) and ($summary == null or .at > $summary.updated))] | last) as $block
  | if $block then {verdict: "blocked", codex_said: ($block.body[0:400])}
    elif $s == null then {verdict: "pending", code_review: null}
    else {verdict: (if $s.code_review.status != "completed" then "pending" elif $s.code_review.commit_sha == $h then "complete" else "stale" end), code_review: $s.code_review} end'
```

It prints one line of JSON: a `verdict`, plus either the `code_review` object step 2 needs (`has_any_findings`, `has_unresolved_findings`) or what Codex said. Keep that line in your notes.

- **`complete`**: the review covers the head commit. Go on.
- **`pending`**: Codex hasn't finished, or hasn't started (no summary comment yet). Wait: run the same command in a background loop (Bash `run_in_background` with an until-loop, or the Monitor tool) about every 60 seconds. Stop at `complete` or `stale`, and give up after 30 minutes. If it times out, tell the maintainer the review never finished.
- **`blocked`**: Codex answered the PR, or the latest `@codex review`, without starting a review: a Codex comment with no review state is newer than both the request and the review summary's last update. This is checked before an older summary, so a failed re-review isn't mistaken for `stale`. For example, it asked for a Codex cloud environment. Stop, show the maintainer `codex_said`, and don't wait. Once they've fixed the cause, a new `@codex review` comment restarts the review (an outward step, so wait for their yes).
- **`stale`**: Codex finished, but on an older commit. Codex doesn't re-review on push. Stop and tell the maintainer, and offer to comment `@codex review` (an outward step, so wait for their yes). Don't wait out the timeout.

## 2. Collect the findings

```bash
gh api graphql --paginate -F o='{owner}' -F n='{repo}' -F p=$PR -f query='query($o:String!,$n:String!,$p:Int!,$endCursor:String){repository(owner:$o,name:$n){pullRequest(number:$p){reviewThreads(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{id isResolved isOutdated path line comments(first:20){nodes{author{login} body url}}}}}}}' \
  --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved|not) | select((.comments.nodes[0].author.login // "")|startswith("chatgpt-codex-connector"))' \
| jq -s .
```

`--paginate` follows `endCursor` through every page of threads, so a long PR loses none. Each thread fetches at most 20 comments: Codex's claim plus the replies. Only the first comment decides the verdict.

Each element is one finding. The first comment is Codex's claim, and later comments are the replies already on the thread. `isOutdated: true` means the lines it points at have changed since.

Read `has_any_findings` and `has_unresolved_findings` from step 1's JSON line. If the list is empty and `has_any_findings` is false, report that Codex found nothing and stop. If the list is empty but `has_unresolved_findings` is true, the findings are somewhere this query doesn't reach. Look at `gh pr view $PR --comments` and the review bodies (`gh api "repos/{owner}/{repo}/pulls/$PR/reviews"`) before reporting.

## 3. Sort each finding

Read the cited file at the PR's head, not just the diff hunk. Then give each finding exactly one verdict:

- **real**: you can state the concrete failure (input, then wrong result), or the diff breaks a rule in AGENTS.md. Check the claim against the code yourself; Codex quoting a rule is not enough.
- **noise**: the claim is false against the code, speculative with no failure you can state, a style matter the linter owns, or a design choice recorded in an ADR or in the design spec the PR description links, as AGENTS.md's "Don't flag" list allows, that the diff doesn't contradict.
- **pre-existing**: real, but this PR didn't introduce it or make it worse (`gh pr diff $PR`). It becomes a follow-up issue, not a fix here.

Every verdict carries a one-line reason citing a file and line, an AGENTS.md rule, an ADR, or the PR's linked design spec. "Codex is right" or "looks fine" is not a reason. If you can't decide without guessing, say so in the table and mark the finding **real** with the action "investigate". Never dismiss a finding because you're unsure.

## 4. Ask once

Show the maintainer one table:

| # | file:line | Codex's claim (one line) | Verdict | Reason | Planned action |
|---|---|---|---|---|---|

The planned action is the fix in one line for **real**, the reply you'll post for **noise**, and the issue title you'll file for **pre-existing**.

Under the table, list the other outward steps the yes covers: the push, the replies and resolves, the issues, and, if anything gets fixed, one `@codex review` afterwards. Then ask whether to go ahead, and wait for an explicit yes.

Until that yes, nothing leaves this machine: no commit push, no thread reply, no resolve, no `gh issue create`, no `@codex review`. The maintainer can approve some rows and change others. Do exactly what they approved.

## 5. Act on the yes

1. **Fixes.** Make one conventional commit per real finding, or per related group, with the commit trailer the session requires. Add a changeset if shipped code in a published package changes (AGENTS.md "Workflow and CI"). Run the gates: `pnpm lint`, `pnpm build:packages`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`. **A red gate stops all of step 5.** Push nothing and post nothing, because a "Fixed in" reply would be false. Report the failure to the maintainer.
2. **Push** the branch.
3. **Issues.** File each pre-existing finding with `gh issue create`, naming the PR and linking the Codex comment URL.
4. **Replies.** Reply on every thread, with `-f` for the body:

   ```bash
   gh api graphql -F id="$THREAD_ID" -f b="$BODY" -f query='mutation($id:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$b}){comment{url}}}'
   ```

   - **real**: "Fixed in <sha>: <what changed>."
   - **noise**: "Not changing this: <reason>."
   - **pre-existing**: "Real, but predates this PR. Tracked in #<n>."
5. **Resolve** the noise and pre-existing threads:

   ```bash
   gh api graphql -F id="$THREAD_ID" -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}'
   ```

   Leave the real ones open, and note their thread ids. The re-review decides what happens to them.

## 6. One re-review

If you pushed fixes, comment `gh pr comment $PR --body "@codex review"`. Wait as in step 1; the head is now your fix commit, so a `stale` verdict means Codex hasn't picked up the request yet. Keep waiting on `stale` here, up to the same 30 minutes. Then run step 2 again. Its list now holds the real threads you left open in round 1, which you recognise by the noted ids, plus any new findings.

Sort the new findings as in step 3. For each round-1 thread, add a row:

- **"resolve: fixed in <sha>, not raised again"** when Codex's re-review didn't comment on it again;
- **"still open: <why>"** when it did.

Show that table in one ask, as in step 4, then act on the yes as in step 5.

Don't request another re-review in this run. Report what is still open, and let the maintainer decide.

## Report

End with:

- the counts by verdict;
- what was pushed (SHAs);
- the issues filed;
- the threads replied to and resolved;
- anything left open.

If a finding showed a gap in AGENTS.md's Review guidelines (Codex flagged noise, or missed something a rule should catch), propose the wording change. Don't make it in this run.
