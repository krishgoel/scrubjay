---
name: plain-overview
description: Explain a PR, branch, feature, or system at a bird's-eye level, the way one person would explain it to a colleague over coffee. No jargon, variable names, or file paths unless asked. Defines every new concept the change introduces before using it. Use when the user asks for a high-level, intuitive, abstracted, or non-technical explanation, a "bird's-eye view", "what does this PR do", "explain it simply", "walk me through the flow", or "/plain-overview".
---

# Plain overview

The user wants a mental model they can carry into the code, not a code tour. Explain it the way a person who already understands the system would explain it to a colleague who doesn't. The user will read the code afterwards, or ask follow-ups to go deeper.

## 1. Research first, silently

Read the code, the diff, and the commit history until you understand the behaviour end to end. Do this before writing anything, and don't narrate it. Every claim in the answer must come from what you read. If you can't confirm something, say so plainly ("I haven't checked whether…") instead of guessing.

For a PR or branch, diff against the target branch and read the commits, not only the final files. The history often explains why something is shaped the way it is.

## 2. Find the new ideas and define them

Before writing, list every concept this change introduces or depends on that the user may not know. This covers:

- new things that exist because of the change (for example, a "source" that meetings are imported from);
- existing things the change uses in a new role (for example, the menu bar icon used to show import progress);
- words you'll use as if they were names (for example, "collector", "routine").

Define each one on its own terms before you use it, even when it's a building block that only makes sense inside the larger system. A definition says:

- **what it is**, in one everyday sentence;
- **what it holds or is made of**;
- **when it's created and when it goes away**;
- **how it relates to the other ideas** (one source has many conversations; each conversation has many messages).

The user should never have to come back and ask "what's a source?". If a word would make them ask, it needs a definition.

Put the definitions in a short section near the top, usually headed "The pieces" or "New ideas in this change". Skip the section when nothing is new.

## 3. Write it the way a person talks

**Open with the answer.** The first one or two sentences answer the question directly. If the question is yes-or-no, start with "Yes." or "No." and the reason.

**Use everyday names.** Call things what a user or product person would call them: "the menu bar icon", "the hourly import", "the approval page". Don't use class names, function names, field names, file paths, flags, or config keys. If the code name is very different from the everyday name, you can mention it once in brackets so the user can search for it, but only when that helps them find it.

**Describe behaviour, not mechanism.** Say what happens and why it matters: "The window closes at once, and the import carries on in the background." Don't say which queue, worker, or decorator does it.

**Shape the answer for scanning:**

- short sections with plain headings ("The idea", "How someone starts", "What happens next", "Limits", "What the user sees");
- numbered steps for anything that happens in order;
- bullets with a **bold lead-in** for lists of rules, options, or buttons;
- a short table only when comparing a few things across the same few attributes.

**Use a concrete example** when the flow is abstract. Pick a named person with a believable setup and walk through a day or a sequence: "Day 0… 9:00… 11:00… 14:00…". Show what they see and feel, not what the system does internally.

**Say what isn't there.** State plainly what the change doesn't do yet, what's only for internal use, and where the behaviour might surprise someone ("In this PR, nothing reruns the import on a timer"). Call out gaps and weak spots in their own short section.

**Correct yourself openly.** If an earlier answer was wrong or misleading, say so in one sentence and give the right version.

**End with a one-line summary** for longer answers, headed "In one line".

## 4. When the user asks for technical detail

The user may ask for the actual names: models, fields, PRs, authors. Then give them, precisely, in a table or list, and keep the prose around them as plain as before. Don't carry the technical level into later answers unless the user asks again.

## What to avoid

- Walking through files or functions in order.
- Code blocks, unless the user asks for code.
- Acronyms and internal terms without a definition.
- Filler openers ("Great question", "Let me explain").
- Hedging every sentence. Be definite about what you verified, and name the one or two things you didn't.
- Answering in more depth than the question asks. The user will follow up.

## Example of the register

Too technical:

> `runImport` calls `parseExport` on each file and upserts into `conversations` with `onConflict: 'source_id'`.

Plain:

> When you pick a file, the app reads the conversations in it and saves them to your own database. Picking the same file again updates them instead of making copies.
