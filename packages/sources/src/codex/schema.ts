import { z } from "zod";
import { content, MCP_ROUTINE_TOOL, time } from "../coding.ts";

const id = z.string().min(1).max(200);

export const metaLine = z.looseObject({
	payload: z.looseObject({
		id,
		cwd: z.string().optional().catch(undefined),
		// A string for a session someone opened; an object for a spawned one.
		source: z.unknown().optional(),
	}),
});

export const messageItem = z.looseObject({
	timestamp: time,
	payload: z.looseObject({
		id: id.optional().catch(undefined),
		role: z.string(),
		content: z.array(
			z.looseObject({ type: z.string(), text: z.unknown().optional() }),
		),
	}),
});

/** Line types holding nothing new, and what they are counted as. */
export const IGNORED = new Map([
	["compacted", "bookkeeping"],
	// Events repeat the response items.
	["event_msg", "event"],
	["inter_agent_communication", "bookkeeping"],
	["inter_agent_communication_metadata", "bookkeeping"],
	["retained_context", "bookkeeping"],
	["token_usage_record", "bookkeeping"],
	["turn_context", "bookkeeping"],
	["world_state", "bookkeeping"],
]);

/** Response items that are not messages, and what they are counted as. */
export const SKIPPED_ITEMS = new Map([
	["additional_tools", "bookkeeping"],
	["agent_message", "subagent"],
	["compaction", "bookkeeping"],
	["configuration_update", "bookkeeping"],
	["custom_tool_call", "tool"],
	["custom_tool_call_output", "tool"],
	["function_call", "tool"],
	["function_call_output", "tool"],
	["ghost_snapshot", "bookkeeping"],
	["image_generation_call", "tool"],
	["local_shell_call", "tool"],
	["reasoning", "thinking"],
	["tool_search_call", "tool"],
	["tool_search_output", "tool"],
	["web_search_call", "tool"],
]);

/** Attachments are not copied; a marker says one was there. */
export const MARKERS = new Map([
	["input_file", "[file]"],
	["input_image", "[image]"],
]);

export const TEXT_BLOCKS = new Set(["input_text", "output_text", "text"]);

/** The call that puts questions to the person, and their answers to it. */
export const askCall = z.looseObject({
	call_id: z.string(),
	name: z.literal("request_user_input"),
	arguments: z.string(),
});
export const questions = z.looseObject({
	questions: z.array(z.looseObject({ id: z.string(), question: z.string() })),
});
export const askOutput = z.looseObject({
	call_id: z.string(),
	output: content,
});
export const answers = z.looseObject({
	answers: z.record(z.string(), z.unknown()),
});
/** One question's answer, read alone so a bad one costs no other. */
export const reply = z.looseObject({ answers: z.array(z.string()) });

export const taskStarted = z.looseObject({
	type: z.literal("task_started"),
	// Seconds since 1970.
	started_at: z.number().int().positive().max(1e11),
});

const tool = z.literal("get_pending");
/** Comments and strings, where a call is only written about. */
const QUOTED =
	/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"?|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*'?|`[^`\\]*(?:\\[\s\S][^`\\]*)*`?/g;
const calls = (script: string) =>
	/\btools\.\w+__get_pending\s*\(/.test(script.replace(QUOTED, " "));
/** The ways a rollout records a call for the routine's work. */
export const routineCall = z.union([
	z.looseObject({
		type: z.literal("function_call"),
		name: tool,
		namespace: z.string(),
	}),
	z.looseObject({
		type: z.literal("function_call"),
		name: z.string().regex(MCP_ROUTINE_TOOL),
	}),
	// Code mode calls tools from a script.
	z.looseObject({
		type: z.literal("custom_tool_call"),
		name: z.literal("exec"),
		input: z.string().refine(calls),
	}),
	z.looseObject({
		type: z.literal("mcp_tool_call_end"),
		invocation: z.looseObject({ tool }),
	}),
	z.looseObject({
		type: z.literal("item_completed"),
		item: z.looseObject({ type: z.literal("McpToolCall"), tool }),
	}),
]);
