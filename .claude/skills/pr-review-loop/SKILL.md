---
name: pr-review-loop
description: Wait for AI review checks, triage review comments, fix them locally, and reply on every thread until the PR is clean. Use on an open PR, from ship-pr, or when asked to handle review comments.
---

# PR Review Loop

Use this skill on any open PR, either right after [ship-pr](../ship-pr/SKILL.md) or on its own. It handles AI review agents (such as Greptile, Codex, Bugbot, or Cursor) and human reviewers. Whether you may merge is set by **Merging** in `AGENTS.md`.

`repository` below is `gh repo view --json nameWithOwner --jq .nameWithOwner`.

## Loop steps

### 1. Check live PR state and wait for active AI reviews

Identify the current branch's PR (`gh pr view --json number,url,body,reviewDecision`) and inspect:

- **Running checks (`gh pr checks`):** Do not block on a human who has not reviewed yet. If an AI review check or CI job is queued or in progress, poll every 60 seconds until it finishes and posts its review.
- **Top-level comments and reviews:** `gh api repos/$repository/issues/<pr>/comments` and `gh api repos/$repository/pulls/<pr>/reviews`.
- **Inline review threads:** `gh api repos/$repository/pulls/<pr>/comments`. Find every unanswered inline comment.

**Exit condition:** No AI review checks are pending, the latest AI review on `HEAD` has no actionable findings, every human and bot thread is answered, and CI is green. Stop and report that the PR is ready to merge.

### 2. Plan the resolution locally

Before editing any files, group every unanswered comment by root cause:

- **In-scope bug, race, or doc mismatch:** Plan a fix for the underlying cause. Prefer deleting a fragile mechanism or simplifying over adding a flag, a retry, or a new abstraction. Each round should keep the diff tight or shrink it.
  - Use [writing-tests](../writing-tests/SKILL.md) to decide whether the fix gets a test. If it does, extend the existing test that owns that contract and watch the assertion fail before applying the fix.
- **Out-of-scope hardening:** Stay inside the scope from [kickoff](../kickoff/SKILL.md). Open a tracking issue if needed (`gh issue create`) and plan to reply with the issue link (`Known gap, tracked in #N.`).
- **Incorrect or moot finding:** Do not churn code to silence a reviewer. Gather the exact code or command output that proves the current behavior is right.
- **Product, security, or design call:** Stop and ask the user before guessing.

### 3. Make the changes, review locally, and push

1. Apply all planned fixes.
2. Review your own `git diff`. If the project has an `ARCHITECTURE.md`, the diff still respects it.
3. Run the check, test, and build commands in `AGENTS.md`. Re-run the change live if runtime behavior changed.
4. Commit with a `type: subject` subject and no body, then `git push` the batch in one push so CI and reviewers restart once.

### 4. Reply on every thread and tag the reviewer

1. **Reply to each inline comment** (`gh api repos/$repository/pulls/<pr>/comments/<comment_id>/replies -f body="..."`):
   - Cite the commit SHA (`Fixed in <short-sha>.`), say what changed and why, and state how you verified it. Claim only what you actually ran.
   - For an out-of-scope or invalid finding, reply with the tracking issue or the concrete evidence.
2. **Post a top-level comment** (`gh pr comment <pr> --body "..."`):
   - **Retriggering an AI reviewer:** Greptile reviews each push on its own. If it did not review `<short-sha>`, tag `@greptileai` and ask for a re-review, with a short summary of the commits and resolved threads.
   - **Replying to a person:** Tag them and write a plain update: what improved, which decisions you made, and which commits resolved which comments.
3. If an AI review was retriggered, return to step 1 and wait for the new pass.
