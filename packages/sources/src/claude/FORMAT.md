# Claude export

ZIPs from Settings > Privacy > Export data. Anthropic documents how to ask for one, not what is in it.

Learned from [convoviz](https://github.com/mohamed-chs/convoviz/blob/main/docs/dev/claude-export-format.md). Last checked 2026-12-24. **Unconfirmed: not yet tried on a real export.**

## What is read

`conversations.json`, a list of conversations. Newer exports are one ZIP per category, sometimes in several parts: pass the entries of all of them.

| Field | Use |
| --- | --- |
| `uuid` | external id and link |
| `name` | title; often empty, then the first prompt is used |
| `created_at`, `updated_at` | record times |
| `chat_messages[].uuid` | part external id; `<uuid>:attachment:<n>` for pasted text |
| `sender` | `human` or `assistant` |
| `content` | `text` and `voice_note` blocks; `text` on the message when there are none |
| `attachments` | text of pasted and uploaded documents, one part each |
| `files` | `[file: name]`; the bytes are not in the export |

## Quirks

- Edits and retries are all exported, linked by `parent_message_uuid`, with no marker for the branch in use. All are imported in time order.
- Reasoning, tool calls and results, and injected context are skipped, except documents Claude wrote (`artifacts`, `create_file`), whose first text is kept. Later edits to them are not applied.
- Conversations do not say which project they belong to.
- Projects, and the memory export, are not imported.
- A message or attachment over 1,000,000 characters is split into `<id>`, `<id>:1` and so on.
