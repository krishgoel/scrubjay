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

Rows have UUID ids, used as external ids. A transcript turn is `<meeting id>:<position>`, so turns added at the end leave earlier ids alone. A turn inserted earlier shifts every id after it: these ids are not stable, and a meeting's parts are to be replaced as a set. Meeting notes are `<meeting id>:summary` and `<meeting id>:note`.

## Quirks

- A transcript is plain text, one `[Name]: words` turn per line, with no per-turn times.
- A meeting starts at `firstTranscriptAt`, else `eventStartAt`, else `createdAt`.
- Most empty notes are a document of blank lines. They are skipped.
- A journal's `date` is midnight UTC on its day, and two entries can share a day. `text` already includes edits made in `document`.
- `attendees` includes rooms (`resource`), which are left out.
- `origin` is `main`, `routine` or `meeting`. Routine threads are kept and labelled.
- Many assistant messages have no `content`, only reasoning or tool calls.
- `createdAtMicros` is only what is left below the millisecond (0 to 999): order by `createdAt`, then by it.
- Attachments (`fileIds`) become a `[attachment]` marker.
- `thinkingContent`, `hiddenContent` and `toolCalls` are never read.
- Littlebird also writes hidden context into `content`, as raw tags. Only closed blocks in these places are removed:
  - an assistant message: `<lb_think>` blocks that open or end it;
  - a routine chat's user message: a leading `<routine-preamble>`, and `<system>` or `<routine-preamble>` blocks that end it, follow a blank line and have the opening tag alone on its line;
  - any other user message: only when `<system>` and `<lb_msg_channel_system>` blocks are all of it.
- A message with something removed is counted as `trimmed:hidden-text`.
- Messages left out are counted: `skipped:message-without-text`, `-hidden-only`, `-without-thread`, `skipped:thread-without-messages`, `skipped:deleted-…`.
- A message over 1,000,000 characters is split into `<id>`, `<id>:1` and so on.
- `versionIds`, `replacesMessageId` and `replacedMessageIds` mark edits. They are almost always empty and older versions are not kept in the table, so every row is imported.
- A question and its answer can share a `createdAt`; the question goes first.
- Rows with a deletion time, and journals with no text, are skipped and counted as `skipped:…`.
- A turn over 1,000,000 characters is split into `<id>`, `<id>:1` and so on. A note over 20,000 characters is reported as failed, alone.

## Not imported

`tldr`, meeting `prep`, and the other tables (action cards, files, agents, calendar events).

## Chats that came from ChatGPT

Threads with `lastImportedMessageId` were imported from ChatGPT. Littlebird gives them and their messages new version 5 UUIDs derived with an unknown namespace, so ids do not match the export. Message times keep microseconds, which points to the original times being preserved.

`matchChats` counts, for each pair, the messages with the same side and words (ignoring spacing, citation markers and `[image]`, `[file: …]` or `[attachment]` placeholders) within one second, pairing each message once. A Littlebird chat goes with the ChatGPT chat sharing the most, if at least one of those is the user's. Each ChatGPT chat is matched once, and a tie is left unmatched. It returns the Littlebird message ids the ChatGPT copy lacks, such as ones added later.

**Unconfirmed:** this has not been tried against a real ChatGPT export.
