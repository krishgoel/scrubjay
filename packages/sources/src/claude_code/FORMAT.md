# Claude Code sessions

`~/.claude/projects/<project>/<session>.jsonl`, one JSON object per line, one file per session. Files in deeper folders are subagents' own and are not read. Claude Code deletes old sessions after a while, so they need importing before then.

The format is not documented; this is what real files held.

## Lines that become messages

| Line | Holds |
| --- | --- |
| `type: "user"` or `"assistant"` | `uuid`, `sessionId`, `timestamp`, `cwd`, `message.content` (a string, or blocks with a `type`) |
| `type: "attachment"`, `attachment.type: "queued_command"`, `commandMode: "prompt"` | a message typed while the assistant was working: `attachment.prompt`, `attachment.source_uuid`. It appears nowhere else. |

What the person says through a tool is kept as their message: the answers to `AskUserQuestion` (`toolUseResult.answers`, or for Conductor's version the result text), and the text after "the user said:" when a tool call is refused. Structured answers count only for a question the session asked, because any tool can return that field.

Otherwise only `text` blocks are kept. An image or a document leaves `[image]` or `[document]`. Thinking, tool calls and tool results are not kept.

Skipped: `isSidechain`, `isMeta`, `isCompactSummary`, `isVisibleInTranscriptOnly`, `isApiErrorMessage`, the model `<synthetic>`, any `origin.kind` other than `human`, a message that is only "[Request interrupted by user]", and harness blocks at the start of a user message (`<system-reminder>`, `<system_instruction>`, `<command-name>` and the like). Text typed after such a block is kept.

Of a slash command, what was typed after it (`<command-args>`) is kept, without the markup, and so is a `!` command (`<bash-input>`). The body the command expands to is an `isMeta` line, so it is skipped.

## The record

| Field | From |
| --- | --- |
| external id | `sessionId` |
| title | the last `custom-title` line, else `ai-title`, else the first line typed |
| project folder | the first `cwd`; later ones change as the session moves about |
| part id | `uuid`, or `source_uuid` for a queued message |

Parts are in time order, and in file order where times are equal. A repeated id counts once: resumed and compacted sessions can repeat messages. A last line with no newline that does not parse is still being written.

Everything left out is counted, as `skipped:<why>` among the unknown events. A line that cannot be read fails alone.

A session is the daily routine's (origin `routine`) when both are true: core's `ROUTINE_MARKER` is on a line of its own in something sent to the model up to the person's first words, and the session called Scrubjay's `get_pending`. The call is a `tool_use` named `mcp__<server>__get_pending`, under any server name. Pasting the prompt is therefore not enough. Anything typed inside a routine run stays with the routine.

Not confirmed: how a real scheduled task stores its first message, and its call.

## Known limits

A message another agent sent through Conductor is stored as the person's: the file has no reliable marker for it. The sync will handle this later.

A routine run is missed when the marker shares its line with other text (a wrapper tag, a prompt flattened to one line, escaped brackets) or when another message of the person's comes first. A session where the person pastes the prompt and has it run is taken for the routine's.
