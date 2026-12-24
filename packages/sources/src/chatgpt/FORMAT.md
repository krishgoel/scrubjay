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

- Only the current branch is imported. Edited and regenerated branches are left behind.
- Custom instructions and memory (`user_editable_context`, `model_editable_context`, hidden messages with content) are counted as `hidden:…`, never imported.
- Reasoning, tool output, browsing and tool calls are skipped. A created canvas is kept as assistant text; canvas edits are only counted, so the text is the first draft.
- Images become `[image]`; voice is its transcription. Files in the ZIP are not imported.
- Citation markers are private-use characters and are removed, keeping entity names.
- A message over 1,000,000 characters is split into `<id>`, `<id>:1` and so on.
- A nested ZIP (Privacy Portal downloads) is not opened; unzip it first.
