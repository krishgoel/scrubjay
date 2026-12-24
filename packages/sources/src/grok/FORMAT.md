# Grok export

A ZIP from grok.com data export, holding `prod-grok-backend.json` several folders deep.

**Community knowledge only, and unconfirmed: not yet tried on a real export.** xAI does not document it. Learned from third-party parsers ([Muti-AI-Web-Export-reader](https://github.com/Kisara-Lab/Muti-AI-Web-Export-reader/pull/11), [grok_export_toolkit](https://github.com/hugoamorales/grok_export_toolkit), [grok-export-viewer](https://github.com/beejaksharam/grok-export-viewer)). Also the [Nexus AI Chat Importer format notes](https://github.com/Superkikim/nexus-ai-chat-importer/blob/main/docs/architecture/providers/grok-export-format.md), observations from one real export; read as evidence, no code taken. Last checked 2026-12-24.

## What is read

`conversations[]`, each a `conversation` and its `responses[].response`.

| Field | Use |
| --- | --- |
| `conversation.id` | external id and link (`grok.com/c/<id>`, unconfirmed) |
| `conversation.title`, `create_time`, `modify_time` | record title and times |
| `response._id` | part external id |
| `sender` | `human` or `assistant`, in any case; others are counted |
| `message` | the text |
| `create_time` | ISO string, epoch number or `{"$date": {"$numberLong": "…"}}` |
| `file_attachments` | an `[attachment]` marker; files are not imported |

## Quirks

- `<grok:render>` citation and file card markup is removed from replies and counted, so cited links are not kept. What the user typed is left alone.
- Retries are all listed and all imported, in time order. A message without a time stays after the one listed before it. At a shared time a question goes before its answer, unless an unanswered question already comes before the answer. A chat that opens with a greeting and has one time throughout can still come out in the wrong order.
- `modify_time` can lag, so a chat ends at the later of it and its newest message.
- Images Grok made (`generated_image_urls`) are `[image]`; the pictures are not imported.
- Reasoning (`thinking_trace`, `agent_thinking_traces`), tool `steps` and `web_search_results` are counted, never imported.
- A missing or overlong id is replaced by a hash, and such a chat has no link. A repeated id with different words is kept under a hash; an exact copy is reported.
- Every other key of the file and every other JSON file is counted; nothing from them is imported.
- Empty messages and chats are counted as `skipped:…`. A message over 1,000,000 characters is split.
- Where most messages have no text, or none has a time, the result says the format may differ.

## Unconfirmed

Every fact on this page comes from third-party parsers. Check these first against a real export:

- the file name, the other files beside it and where the lists sit;
- the field names, the sender values and the shapes of `_id` and `create_time`;
- the `grok:render` markup and the link form.
