@AGENTS.md

## Claude Code only

- Before opening a PR, run `/code-review` on the branch (its diff against master), fix the Critical and Important findings, and list any finding you leave in the PR body.
- After opening a PR, run `/codex-triage`. It waits for Codex's review of the PR's head commit, sorts the findings, and asks before pushing or replying.
- To prepare a release PR, use the user-invoked `/release-pr` skill (it runs `scripts/release-pr.sh`).
- Write `@codex` only in a deliberate `@codex review` comment, never in PR descriptions, commit messages or other comments. Codex treats any mention as a request and may start a cloud task instead of reviewing.
