---
name: writing-tests
description: Decide whether a change gets a test and how to write one that fails when a real behavior breaks. Use when implementing a feature, fixing a bug, or writing or reviewing tests.
---

# Testing

One rule:

**A test earns its place only if it goes red when something a user, a security property, or another program depends on breaks, and stays green through every refactor that keeps that behavior.**

A test that cannot go red is noise. A test that goes red on a refactor is a tax. Tests written after the code tend to copy what the code does instead of what it should do, so they agree with the bug.

The project's `AGENTS.md` can name the entry points. It cannot lower this bar.

## 1. Does this change get a test?

Some changes always need an attack test first: see **Merging** in `AGENTS.md`.

| Change | Test? |
|---|---|
| Bug fix a user, an attacker, or another program would notice | **Yes**, written before the fix. A review finding below that bar gets a fix, or a gap noted in the PR, but no test. |
| Behavior at a boundary someone else calls (an HTTP route, a CLI, a public function that is the product) or a pure decision with real edge cases | **Yes.** Extend the test that already owns that contract before adding a new one. A security property means sign-in, keeping people's data apart, secrets, or a boundary between programs. Size limits and schema limits are not, unless there is a concrete attack. |
| Wiring, a pass-through, or a thin call to the OS or another program | **No.** Check it by hand. |
| UI with no harness | **No.** Do not mock the DOM or a window toolkit to manufacture a test. Run the thing. |
| Refactor, rename, move, config, styling, docs | **No new test.** Existing tests must pass unedited. |
| Unchanged code | **No**, unless asked. |
| User says delete tests | If the test is junk, delete it. If it guards a real behavior a user or a security check depends on, make a brief plain-English case for keeping it. If the user still says delete, delete it. |

## 2. Where to poke in and what to fake

Test through the boundary a caller actually uses. Keep our own code real. Fake only out-of-process things we do not own, and fake them at the wire (a local server, a fake binary), never by mocking our own modules.

- A stand-in HTTP server binds to `127.0.0.1` on port `0`, answers only the paths it models, and returns `404` for everything else.
- Copy response shapes from real runs. Do not invent what an external tool returns.
- If the test relies on the stand-in being reached, assert on the request count or the payload so a skipped call cannot pass.
- Add a test-only parameter only for an out-of-process dependency with no wire (a keychain, opening a browser, a binary path). Production defaults to the real thing. Our own modules never grow seams so tests can mock each other.

## 3. Checklist before keeping any test

1. **Behavior, not implementation:** Can you state what the test checks in one sentence without naming an internal function?
2. **Real dependent:** Would a user, an attacker, or another program notice if this broke?
3. **Spec-first oracle:** Are the expected values written from the contract before running the code? Never copy actual output into the assertion, and never compute the expected value with the code under test.
4. **Single owner:** Does an existing test already own this contract? Add a step or a table row there. A new test file needs a one-line reason in the PR description.
5. **Watched it fail:** Did you break the production line it guards and watch this exact assertion turn red? A new test that passed on its first run proves nothing.
6. **Deterministic and fast:** Passes alone and in random order. No sleeps, no real network, no real credentials, no live model calls. Clean up processes and servers.

## 4. What to delete or reject on sight

- Mocking or spying on our own code, or asserting the order our own functions called each other.
- Snapshots, tests that read source files, tests of private helpers, and assertions that cannot fail (`toBeTruthy`, a missing `await` on a rejection).
- Tests that a library, a typechecker, or a linter works.
- Two of our own declarations agreeing. That is a type, not a test.
- Loosening a red test: never get to green by weakening an assertion, deleting a case, adding a skip, or raising a timeout. Fix the code, or say in the PR why the behavior changed.

## 5. Evals are not tests

Deterministic mechanics around a model (spawning, streaming, schema checks, retries, cancellation, cost limits) are tested with a fake, as above.

Whether a model picked the right tool or wrote a good answer is an **eval**, and evals do not gate CI unless the user asks:

- Grade the outcome in the environment, not the sequence of tool calls or the model's self-report.
- Prefer a deterministic grader over a model judging a model.

## 6. Verification before shipping

1. Break the production line the test guards, confirm that assertion fails, restore the code, and confirm with `git diff` that nothing else changed.
2. Run the check, test, and build commands in `AGENTS.md`.
3. In the verification summary, state only what you actually ran and what still needs a manual check.
