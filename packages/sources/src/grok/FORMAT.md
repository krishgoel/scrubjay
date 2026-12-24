# Grok export

A ZIP from grok.com data export, holding `prod-grok-backend.json` several folders deep.

**Community knowledge only, and unconfirmed: not yet tried on a real export.** xAI does not document it. Learned from third-party parsers ([Muti-AI-Web-Export-reader](https://github.com/Kisara-Lab/Muti-AI-Web-Export-reader/pull/11), [grok_export_toolkit](https://github.com/hugoamorales/grok_export_toolkit), [grok-export-viewer](https://github.com/beejaksharam/grok-export-viewer)). Last checked 2026-12-24.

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

- `<grok:render>` citation and file card markup is removed, so cited links are not kept.
- Reasoning (`thinking_trace`) is never read.
- Retries are all listed and all imported, in time order.
- The export's projects, tasks and media posts are not imported.
- Empty messages and chats are counted as `skipped:…`. A message over 1,000,000 characters is split.
