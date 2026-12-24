# ChatGPT export

A ZIP from Settings > Data controls > Export data. Undocumented by OpenAI and changes without notice.

Learned from [convoviz](https://github.com/mohamed-chs/convoviz/blob/main/docs/dev/export-format.md). Last checked 2026-12-24. **Unconfirmed: not yet tried on a real export.**

## What is read

`conversations.json`, or `conversations-000.json`, `-001` and so on, in number order. A file is a list of conversations. Large downloads can be several ZIPs: pass the entries of all of them.

| Field | Use |
| --- | --- |
| `conversation_id`, else `id` | external id and link |
| `title`, `create_time`, `update_time` | record title and times (epoch seconds) |
| `mapping` | message tree; `parent` links the nodes, and newer exports have no `children` |
| `current_node` | the leaf last viewed; the chat is its chain of parents |
| `gizmo_id` | a project when it starts `g-p-`, otherwise a custom GPT |
| message `id`, else node id | part external id |

## Quirks

- Only the current branch is imported. Without a usable `current_node`, the branch ending in the newest message is used, or the last listed one where a time is missing. Other messages are counted.
- Where some user or assistant messages do not hang from the top of that branch, a link is broken: every message is imported by time, never before its parent (one without a time stays after the one listed before it), and `broken-branch:all-imported` is counted. A chat missing only its root keeps its own branch.
- `bun packages/sources/src/chatgpt/report.ts <export.zip>` prints counts for an export, and saves nothing.
- **An import never deletes.** If a later export follows another branch, the answers from both stay, each with its own id and time.
- Everything left out is counted as `skipped:…`: other branches, tool messages, images and calls, reasoning, custom instructions and memory, hidden messages, voice without a transcript, empty chats, nameless uploads and every other JSON file in the ZIP, by category.
- A created canvas is kept as assistant text. An edit that replaces the whole canvas is kept too; other edits are only counted. `:::writing` blocks are ordinary text.
- `metadata.model_dil_v2.fallbackMarkdown`, when present, is the readable form of a reply and is used.
- Uploads are `[file: name]`, images `[image]`; files in the ZIP are not imported.
- Citation markers are private-use characters, removed from assistant text only, keeping entity names and link labels.
- A missing, empty, overlong or repeated message id is replaced by the node id, or a hash.
- A message over 1,000,000 characters is split into `<id>`, `<id>:1` and so on.
- A lone `conversations.json` is told from Claude's by its content (`detect.ts`).
- A gap in the numbered files is reported. A nested ZIP (Privacy Portal downloads) is not opened; unzip it first.

## Known gap

A missing **last** numbered file goes unnoticed; only gaps before the last are reported. `export_manifest.json` may list the files, which would close this.

## Unconfirmed

Every fact on this page comes from public descriptions. Check these first against a real export:

- the numbered file names and the other files beside them;
- that `parent`, `current_node`, `create_time` and `gizmo_id` (`g-p-`) mean what is said above;
- the content types and part types, and which messages are hidden;
- how tool calls and canvases look when `recipient` is missing, and the `{updates: [{pattern, replacement}]}` edit shape;
- the citation marker layout, `metadata.attachments` and `fallbackMarkdown`.
