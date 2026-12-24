# Littlebird

A local SQLite database, `littlebird.sqlite`. Each table holds one JSON object per row in `data`. Open it read-only; the parser takes the rows, not the file. A live database keeps recent rows in its write-ahead log, so `immutable` is only for a closed copy.

Learned from one real database (keys, types and counts only). Last checked 2026-12-24. Littlebird does not document it.

## What is read

| Table | Fields | Becomes |
| --- | --- | --- |
| `meetings` | `name`, `personifiedTranscript`, `attendees`, `projectId`, times | a meeting record |
| `meetings` | `summary` (markdown) | a `summary` note on that meeting |
| `meetings` | `notes` (a ProseMirror document) | a `note` on that meeting |
| `journals` | `text`, `date` | a note titled with its date |
| `threads`, `messages` | `title`, `origin`, `role`, `content`, `createdAt` | a conversation |
| `projects` | `name` | the project hint |

## Ids

Rows have UUID ids, used as external ids. A transcript turn is `<meeting id>:<position>`, so turns added at the end leave earlier ids alone. Meeting notes are `<meeting id>:summary` and `<meeting id>:note`.

## Quirks

- A transcript is plain text, one `[Name]: words` turn per line, with no per-turn times.
- A meeting starts at `firstTranscriptAt`, else `eventStartAt`, else `createdAt`.
- Most empty notes are a document of blank lines. They are skipped.
- A journal's `date` is midnight UTC on its day, and two entries can share a day. `text` already includes edits made in `document`.
- `attendees` includes rooms (`resource`), which are left out.
- `origin` is `main`, `routine` or `meeting`. Routine threads are kept and labelled.
- Many assistant messages have no `content`, only reasoning or tool calls. They are skipped.
- `thinkingContent`, `hiddenContent` and `toolCalls` are never read.
- `versionIds`, `replacesMessageId` and `replacedMessageIds` mark edits. They are almost always empty and older versions are not kept in the table, so every row is imported.
- Rows with a deletion time are skipped.
- A question and its answer can share a `createdAt`; the question goes first.

## Not imported

`tldr`, meeting `prep`, and the other tables (action cards, files, agents, calendar events).

## Chats that came from ChatGPT

Threads with `lastImportedMessageId` were imported from ChatGPT. Littlebird gives them and their messages new version 5 UUIDs derived with an unknown namespace, so ids do not match the export. Message times keep microseconds, which points to the original times being preserved. `matchChats` therefore pairs a Littlebird chat with a ChatGPT one when a user message has the same words (ignoring spacing) within one second.

**Unconfirmed:** this has not been tried against a real ChatGPT export.
