---
name: kickoff
description: Align on intent, split work into PR-sized slices, and lock the scope, file list, and line budget before writing code. Use at the start of any new task, feature, bug fix, or refactor.
---

# Kickoff

Load this skill on the first back-and-forth with the user before writing code. Your job is to turn the request into a tight, agreed scope, whether it is a single change or a sequence of PRs, so every slice does one thing and stays small.

This file is the single source of truth for how scope is defined. [ship-pr](../ship-pr/SKILL.md) reuses the scope locked in here.

## 1. Align on intent and slices

Investigate the codebase first so you propose concrete files and numbers, not guesses. Check open issues with `gh issue list`. Clarify any product or design ambiguity with the user, then agree on how the task breaks down:

- If the task spans multiple concerns, split it into an ordered list of PR slices and fully scope the slice you are about to build first. Each PR must be atomic and semantically meaningful, without being overly divisive.
- For the active slice, lock in this **Scope Agreement** with the user:
  1. **One concern** (one sentence) and any **related issues** (`Fixes #N` if this slice fully resolves the issue, or `Part of #N` if it is one slice of a larger issue).
  2. **Base branch:** Branch off `main` unless this slice's code directly calls unmerged code from an earlier slice (only then stack on it).
  3. **Requirements (`In scope`):** The concrete behaviors or outcomes this slice delivers.
  4. **Left out (`Out of scope`):** What is deliberately deferred to later slices or follow-ups.
  5. **Files to add or change**, placed where `ARCHITECTURE.md` says they belong if the project has one.
  6. **Line budget** (estimated source and test lines separately, excluding lockfiles and generated files):
     - Up to 400 changed lines is normal.
     - 400 to 800 needs a one-line reason in the plan.
     - Over 800 requires the user's explicit OK for that slice.

## 2. Hold the line while building

Once the user approves the plan, the Scope Agreement becomes the contract for the build:

- Do not touch files or add hardening outside the agreed requirements.
- Follow [writing-tests](../writing-tests/SKILL.md) for which changes get a test and how to write it.
- If the implementation exceeds the agreed line budget, finish building the slice and explain why the budget was exceeded at the top of the PR description.
