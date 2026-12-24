# Codex sessions

`~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, often compressed to `.jsonl.zst`. The app decompresses, with a size cap; the parser takes text.

The format is not documented; this is what real files held.

## Lines

Each is `{ timestamp, type, payload }`.

| `type` | Use |
| --- | --- |
| `session_meta` | `payload.id` (the record's id), `payload.cwd`, `payload.source`. An object with `subagent` marks a spawned session, which is skipped: its parent holds the task and the result. |
| `response_item` with `payload.type: "message"` | `role` and `content[].text`. Only `user` and `assistant`; `developer` is the harness. |
| `event_msg` | repeats the messages, so it is ignored |

Tool calls, their output and reasoning are other `response_item` types and are not kept. An `input_image` or `input_file` block leaves `[image]` or `[file]`. Harness blocks at the start of a user message are removed, including the `# AGENTS.md instructions` block. A `!` command (`<user_shell_command>`) keeps the command and drops the result.

Parts are in time order, and in file order where times are equal. Everything left out is counted, as `skipped:<why>` among the unknown events.

## Answers to questions

The answers to `request_user_input` (the call's questions and its output) become a message of the person's, as do answers and refusals written out in a copied session. A copy has no call ids, so only the first result after a question can be its answer, and a refusal is read only from a result marked as an error.

## Sessions imported from other agents

Codex can copy another agent's sessions into its own folder. In these, tool calls and output are written as assistant text starting `[external_agent_tool_call` or `[external_agent_tool_result`, which is dropped. Messages have no `id`, so a part is named by its line's time and number. Their line times are when the copy was made, so they are dated by the latest `task_started.payload.started_at` before them.

They are imported like any other session. A copy of a Claude Code session therefore appears under both sources, but the copy survives when the original is deleted.

## One thread, two files

Two files can carry the same `payload.id` with different messages. Both yield a record with that id, so whatever saves records must add to the parts already there, not replace them.

A session is the daily routine's (origin `routine`) when both are true: core's `ROUTINE_MARKER` is on a line of its own in something sent to the model up to the person's first words, and the session called Scrubjay's `get_pending`. The call is a `function_call` (`get_pending` with a `namespace`, or `mcp__<server>__get_pending`), `tools.<server>__get_pending(` in the code of an `exec` script (not in a comment or string), an `mcp_tool_call_end` or completed `McpToolCall` event, or a copied call, under any server name. Pasting the prompt is therefore not enough. Anything typed inside a routine run stays with the routine.

Not confirmed: how a real scheduled task stores its first message, and its call.

## Known limits

A message another agent sent through Conductor is stored as the person's: the file has no reliable marker for it. The sync will handle this later.

A routine run is missed when the marker shares its line with other text (a wrapper tag, a prompt flattened to one line, escaped brackets) or when another message of the person's comes first. A session where the person pastes the prompt and has it run is taken for the routine's.
