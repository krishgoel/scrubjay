# Claude export

ZIPs from Settings > Privacy > Export data. Anthropic documents how to ask for one, not what is in it.

Learned from [convoviz](https://github.com/mohamed-chs/convoviz/blob/main/docs/dev/claude-export-format.md). Last checked 2026-12-24. **Unconfirmed: not yet tried on a real export.**

## What is read

`conversations.json`, a list of conversations. Newer exports are one ZIP per category, sometimes in several parts: pass the entries of all of them.

| Field | Use |
| --- | --- |
| `uuid` | external id and link |
| `name` | title; often empty, then the first prompt is used |
| `created_at`, `updated_at` | record times; a missing start falls back to the messages' |
| `chat_messages[]`, or `messages[]` | the messages; browser export tools use the second |
| `chat_messages[].uuid` | part external id; `<uuid>:attachment:<n>` for pasted text |
| `parent_message_uuid` | keeps a reply after what it answers |
| `sender` | `human` or `assistant` |
| `content`, `text` | `text` and `voice_note` blocks, and their copy on the message |
| `attachments` | text of pasted and uploaded documents, one part each |
| `files` | `[file: name]`; the bytes are not in the export |

## Quirks

- Edits and retries are all exported, with no marker for the branch in use. All are imported, by time to the microsecond, parents first.
- Where `text` and `content` disagree, no words are dropped and `text-differs-from-content` is counted. The "not supported on your current device" placeholder in `text` is not words.
- Everything left out is counted as `skipped:…`: reasoning, tool calls and results, widgets, injected context, edits to documents, nameless files, attachments without text, empty chats, and every other JSON file (projects and their documents, memory, account), by category.
- Documents Claude wrote (`artifacts`, `create_file`, `Write`) are kept, including a rewrite. Edits to them are not applied.
- A tool's input is only read for those writing tools.
- A missing or overlong id is replaced by a hash. A repeated id with different words is kept under a hash; an exact copy is reported.
- Two replies to one message are counted as `branches:all-imported`.
- `content` may also be a plain string. Any other odd shape is counted as unreadable.
- Conversations do not say which project they belong to.
- A message or attachment over 1,000,000 characters is split into `<id>`, `<id>:1` and so on.
- Numbered files (`conversations-000.json`) are read too. What the files hold tells the export from ChatGPT's; names are the fallback (`detect.ts`).

## Order at a shared time

With no parent links, an answer listed before its question at the same time is put after it, unless a question already comes right before the answer. A chat that opens with a greeting and has one time throughout can still come out in the wrong order.

## Not imported

Claude's memory (`memories.json`, or `memories/<account>.json`). An export holding only memory is recognised and says that it is not imported; beside conversations it is counted as unread.

## Unconfirmed

Every fact on this page comes from public descriptions. Check these first against a real export:

- the file names beside `conversations.json` and how a split export is divided;
- the field names above, and that `text` copies the text blocks;
- the block types, the placeholder wording and the writing tools' names and inputs;
- whether `parent_message_uuid` is in the export at all.
