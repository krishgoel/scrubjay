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
| `projects` | `name` | the project hint |

## Ids

Rows have UUID ids, used as external ids. A transcript turn is `<meeting id>:<position>`, so turns added at the end leave earlier ids alone. A turn inserted earlier shifts every id after it: these ids are not stable, and a meeting's parts are to be replaced as a set. Meeting notes are `<meeting id>:summary` and `<meeting id>:note`.

## Quirks

- A transcript is plain text, one `[Name]: words` turn per line, with no per-turn times.
- A meeting starts at `firstTranscriptAt`, else `eventStartAt`, else `createdAt`.
- Most empty notes are a document of blank lines. They are skipped.
- A journal's `date` is midnight UTC on its day, and two entries can share a day. `text` already includes edits made in `document`.
- `attendees` includes rooms (`resource`), which are left out.
- Rows with a deletion time, and journals with no text, are skipped and counted as `skipped:…`.
- A turn over 1,000,000 characters is split into `<id>`, `<id>:1` and so on. A note over 20,000 characters is reported as failed, alone.

## Not imported

`tldr`, meeting `prep`, and the other tables (action cards, files, agents, calendar events).
