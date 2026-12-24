---
name: ship-pr
description: Verify changes against the agreed scope, capture UI screenshots, write the two-part PR description, and open or update the PR. Use when finishing implementation or when asked to open or ship a PR.
---

# Shipping a PR

## 1. Verify before opening

1. **Scope check:** Read your full `git diff` against the base branch and check it against the Scope Agreement from [kickoff](../kickoff/SKILL.md):
   - Delete any code, comments, or tests outside the agreed requirements.
   - Confirm changed lines (excluding lockfiles and generated files) are within the agreed line budget.
   - If the project has an `ARCHITECTURE.md`, confirm every new file sits where it says.
   - Confirm every test satisfies [writing-tests](../writing-tests/SKILL.md), including watching each new assertion fail with its guarded line broken.
2. **Automated checks:** From the repo root, run the check, test, and build commands listed in `AGENTS.md`. Skip a command the file does not list. Every listed one must pass.
3. **Live verification:** Run the change the way a person would. Use the dev command in `AGENTS.md` when there is one.
4. **Capture visual proof (required for UI or design changes):**
   - Save screenshots (light and dark if the UI was added or changed) or a short video of the real running window or page into a temporary folder outside git (for example, `/tmp/pr-artifacts/`).
   - Never commit screenshots or videos to the repository.
   - The repo is public, so capture invented data only.

## 2. Write the PR description and open the PR

No em dashes (use regular hyphens) and no checkboxes anywhere in the description.

The title has to pass `.github/workflows/pr-title.yml`: `type: subject`, optional scope, at most 72 characters, lowercase subject, no trailing period.

**Issue linking:** Link every related GitHub issue near the top of the description:

- Use `Fixes #123` (or `Closes #123`) when this PR fully resolves the issue.
- Use `Part of #123` or `Related to #123` when this PR is one slice of a larger issue or leaves follow-up work open.

### Part 1: Human Overview

Write this section in plain English with no code jargon or AI filler. A person should understand what changed and what needs judgment without reading the diff:

1. **What changes for you:** 2-3 sentences on what happened before, what happens now, and the linked issues.
2. **Screenshots / Demo:** Show the change wherever there is something to see. With no UI, use a short block with an invented input and the real output. For any UI or visual change, reference the local media files in the Markdown (each video on its own paragraph), then open the PR and check they render:

   ```md
   **Updated settings (dark)**
   ![Updated settings (dark)](/tmp/pr-artifacts/after-dark.png)

   ![](/tmp/pr-artifacts/demo.mp4)
   ```

3. **How it flows:** A short walkthrough of the end-to-end user or system lifecycle.
4. **Decisions and left for later:** The trade-offs made in this PR, why they were chosen, and what was deliberately left out.

### Part 2: Agent and Reviewer Context

Write this section for review agents. Be dense and exact. Name the files, symbols, and invariants so an agent can audit the diff against them:

1. **Scope and budget:** The Scope Agreement from [kickoff](../kickoff/SKILL.md), including the line budget versus the actual changed lines.
2. **Technical breakdown:** How data flows, which files changed, and the invariants reviewers should check.
3. **Verification:** Verifiable facts only. Exact commands run, test counts, red-to-green checks, live runs, and what still needs a manual check.

### Publish with `gh`

Write the description to `/tmp/pr-body.md`, push the branch, and create or update the PR. `gh` uploads each `--attach` file and rewrites the matching local path in the body:

```sh
gh pr create \
  --title "<type>: <subject>" \
  --body-file /tmp/pr-body.md \
  --attach /tmp/pr-artifacts/after-dark.png \
  --attach /tmp/pr-artifacts/demo.mp4
```

Use `gh pr edit <number> --body-file /tmp/pr-body.md --attach ...` when updating an existing PR. Merging follows **Merging** in `AGENTS.md`.

## 3. Run the review loop

Right after opening or updating the PR, read and follow [pr-review-loop](../pr-review-loop/SKILL.md).
