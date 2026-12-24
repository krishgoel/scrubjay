import { z } from "zod";
import { content, time } from "../coding.ts";

const id = z.string().min(1).max(200);
// A field we only filter on never costs the message when it has another shape.
const origin = z.looseObject({ kind: z.string() }).optional().catch(undefined);
const flag = z.boolean().optional().catch(undefined);
const maybe = z.string().optional().catch(undefined);

/** A `user` or `assistant` line. */
export const messageLine = z.looseObject({
	type: z.enum(["user", "assistant"]),
	uuid: id,
	sessionId: id,
	timestamp: time,
	cwd: maybe,
	isSidechain: flag,
	isMeta: flag,
	isCompactSummary: flag,
	isVisibleInTranscriptOnly: flag,
	isApiErrorMessage: flag,
	origin,
	message: z.looseObject({ model: maybe, content }),
});

/** A call that puts a question to the person. */
export const question = z.looseObject({
	id: z.string(),
	name: z.string().regex(/AskUserQuestion$/),
	input: z.looseObject({
		questions: z.array(z.looseObject({ question: z.string() })),
	}),
});

export const toolResult = z.looseObject({
	tool_use_id: z.string().catch(""),
	is_error: z.boolean().catch(false),
	content: z
		.union([z.string(), z.array(z.looseObject({ text: z.string().catch("") }))])
		.catch(""),
});

/** The structured answers Claude Code keeps beside a result. */
export const answered = z.looseObject({
	answers: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
	annotations: z
		.record(z.string(), z.looseObject({ notes: z.string().optional() }))
		.optional()
		.catch(undefined),
});

/** A message typed while the assistant was still working. */
export const queuedLine = z.looseObject({
	uuid: id,
	sessionId: id.optional().catch(undefined),
	timestamp: time,
	isSidechain: flag,
	attachment: z.looseObject({
		commandMode: z.literal("prompt"),
		source_uuid: id.optional(),
		isMeta: flag,
		origin,
		prompt: content,
	}),
});

/** Line types that hold nothing anyone said. */
export const IGNORED = new Set([
	"agent-color",
	"agent-name",
	"agent-setting",
	"api-request",
	"api-request-blob",
	"api-request-route",
	"api-request-shape",
	"atis-latch",
	"call-started",
	"cost-state",
	"file-history-delta",
	"file-history-snapshot",
	"isolation-latch",
	"last-prompt",
	"mode",
	"permission-mode",
	"pr-link",
	"progress",
	"queue-operation",
	"session-owner",
	"summary",
	"system",
	"tools-used",
	"worktree-state",
]);

/** Content blocks that are not imported, and what they are counted as. */
export const SKIPPED_BLOCKS = new Map([
	["redacted_thinking", "thinking"],
	["server_tool_use", "tool"],
	["thinking", "thinking"],
	["tool_result", "tool"],
	["tool_use", "tool"],
	["web_search_tool_result", "tool"],
]);

/** Attachments are not copied; a marker says one was there. */
export const MARKERS = new Map([
	["document", "[document]"],
	["image", "[image]"],
]);
