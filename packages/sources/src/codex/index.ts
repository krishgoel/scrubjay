import type { FileSource, SourceEvent } from "@scrubjay/core";
import type { z } from "zod";
import {
	badLine,
	type content,
	jsonLines,
	type Message,
	refusal,
	routineRun,
	session,
	skipped,
	time,
	typed,
	unknown,
} from "../coding.ts";
import { parseJson } from "../zip.ts";
import {
	answers,
	askCall,
	askOutput,
	IGNORED,
	MARKERS,
	messageItem,
	metaLine,
	questions,
	reply,
	routineCall,
	SKIPPED_ITEMS,
	TEXT_BLOCKS,
	taskStarted,
} from "./schema.ts";

/** Sessions imported from another agent write its tool calls out as replies. */
const IMPORTED_TOOL =
	/^\[external_agent_tool_(call|result)\b[\s\S]*\[\/external_agent_tool_\1\]\s*$/;

/** A copy writes an answer out as a result of the call that asked. */
const COPIED_ASK = /^\[external_agent_tool_call: [\w-]{0,100}AskUserQuestion\]/;
const COPIED_CALL = /^\[external_agent_tool_call: /;
const COPIED_FETCH = /^\[external_agent_tool_call: mcp__[\w-]+__get_pending\]/;
const COPIED_RESULT = /^\[external_agent_tool_result[^\]\n]{0,40}\]\n/;
const ANSWERED =
	/^(?:The user answered|Your questions have been answered|User has answered|User responses)/;

/** The person's words inside a copied tool result, if it holds any. */
function copiedAnswer(text: string, asked: boolean): string | undefined {
	const header = COPIED_RESULT.exec(text)?.[0];
	if (!header) return;
	const body = text
		.replace(COPIED_RESULT, "")
		.split("\n[/external_agent_tool_result]")[0];
	if (!body) return;
	if (asked && ANSWERED.test(body)) return body;
	// Output of a tool that worked can quote a refusal.
	return header.includes(": error]") ? refusal(body) : undefined;
}

function json<T>(schema: z.ZodType<T>, text: string): T | undefined {
	try {
		return schema.safeParse(parseJson(Buffer.from(text))).data;
	} catch {
		return undefined;
	}
}

/** Each question with what was answered, and whether any could not be read. */
function replies(
	asked: Map<string, string>,
	output: z.infer<typeof content>,
): { said: string; broken: boolean } {
	const blocks = typeof output === "string" ? [{ text: output }] : output;
	// A block's text comes from the file and need not be a string.
	const texts = blocks.flatMap(({ text }) =>
		typeof text === "string" ? text : [],
	);
	const text = texts.join("");
	const given = Object.entries(json(answers, text)?.answers ?? {});
	const read = given.flatMap(([id, value]) => {
		const one = reply.safeParse(value);
		return one.success
			? `Question: ${asked.get(id) ?? id}\nAnswer: ${one.data.answers.join(", ")}`
			: [];
	});
	const broken = texts.length < blocks.length || read.length < given.length;
	return { said: read.join("\n\n"), broken };
}

type Item = z.infer<typeof messageItem>["payload"];

/** One message's text; whatever else it holds is marked or counted. */
function* read(
	{ id, content }: Item,
	role: Message["role"],
): Generator<SourceEvent, string> {
	const pieces = [];
	for (const block of content) {
		const marker = MARKERS.get(block.type);
		if (marker) pieces.push(marker);
		else if (!TEXT_BLOCKS.has(block.type) || typeof block.text !== "string")
			yield unknown(block.type, "block:");
		else if (role === "assistant") {
			// Only imported messages, which have no id, carry written-out tools.
			if (!id && IMPORTED_TOOL.test(block.text)) yield skipped("tool");
			else pieces.push(block.text);
		} else {
			const said = typed(block.text, "codex");
			if (said.skipped) yield skipped(said.skipped);
			pieces.push(said.text);
		}
	}
	return pieces.filter((piece) => piece.trim()).join("\n\n");
}

/** One rollout file is one session. The app decompresses `.zst` first. */
function* parse(text: string): Iterable<SourceEvent> {
	const messages: Message[] = [];
	let id: string | undefined;
	let folder: string | undefined;
	let seenMeta = false;
	let started: string | undefined;
	let copiedAsk = false;
	const routine = routineRun();
	const calls = new Map<string, Map<string, string>>();

	for (const { number, value, unfinished } of jsonLines(text)) {
		if (!value) {
			yield unfinished ? skipped("unfinished-line") : badLine(number);
			continue;
		}
		const { type } = value;
		if (type === "session_meta") {
			const meta = metaLine.safeParse(value);
			if (!meta.success) {
				yield badLine(number);
				continue;
			}
			// Later ones describe what was forked from, not this session.
			if (seenMeta) {
				yield skipped("bookkeeping");
				continue;
			}
			seenMeta = true;
			const { source } = meta.data.payload;
			// The parent session already holds the task and the result.
			if (typeof source === "object" && source && "subagent" in source)
				return yield skipped("subagent-session");
			id = meta.data.payload.id;
			folder = meta.data.payload.cwd;
		} else if (type === "response_item") {
			if (routineCall.safeParse(value.payload).success) routine.fetched();
			const item = (value.payload as { type?: unknown } | undefined)?.type;
			const call = askCall.safeParse(value.payload);
			if (item === "function_call" && call.success) {
				const asked = json(questions, call.data.arguments)?.questions ?? [];
				calls.set(
					call.data.call_id,
					new Map(asked.map((q) => [q.id, q.question])),
				);
			}
			const output = askOutput.safeParse(value.payload);
			const asked = output.success && calls.get(output.data.call_id);
			if (item === "function_call_output" && output.success && asked) {
				const at = time.safeParse(value.timestamp);
				const { said, broken } = replies(asked, output.data.output);
				if (broken)
					yield {
						type: "failed",
						reason: `Line ${number} holds an answer that could not be read.`,
					};
				if (said && at.success) {
					const id = output.data.call_id;
					messages.push({ id, role: "user", at: at.data, text: said });
					continue;
				}
			}
			if (item !== "message") {
				const why = typeof item === "string" && SKIPPED_ITEMS.get(item);
				yield why ? skipped(why) : unknown(item, "item:");
				continue;
			}
			const line = messageItem.safeParse(value);
			if (!line.success) {
				yield badLine(number);
				continue;
			}
			const { payload, timestamp } = line.data;
			const { role } = payload;
			// The routine's prompt may arrive as any of these, or inside a wrapper.
			if (role !== "assistant") routine.heard(payload.content);
			// `developer` and `system` messages are the harness.
			if (role !== "user" && role !== "assistant") {
				yield skipped("developer");
				continue;
			}
			// No id: copied from another agent, and dated when it was copied. The
			// turn it belongs to still carries the original time.
			const at = (!payload.id && started) || timestamp;
			// Two files can share one thread, so the line alone could collide.
			const partId = payload.id ?? `${timestamp}/${number}`;
			const only = payload.content[0]?.text;
			if (!payload.id && role === "assistant" && typeof only === "string") {
				if (COPIED_FETCH.test(only)) routine.fetched();
				const answer = copiedAnswer(only, copiedAsk);
				// Only the first result after a question can be its answer.
				copiedAsk =
					COPIED_ASK.test(only) || (copiedAsk && COPIED_CALL.test(only));
				if (answer) {
					messages.push({ id: partId, role: "user", at, text: answer });
					continue;
				}
			}
			const said = yield* read(payload, role);
			if (said && role === "user") routine.spoke();
			if (said) messages.push({ id: partId, role, at, text: said });
		} else {
			if (type === "event_msg" && routineCall.safeParse(value.payload).success)
				routine.fetched();
			const turn = taskStarted.safeParse(value.payload);
			if (type === "event_msg" && turn.success)
				started = new Date(turn.data.started_at * 1000).toISOString();
			const why = typeof type === "string" && IGNORED.get(type);
			yield why ? skipped(why) : unknown(type);
		}
	}

	const origin = routine.origin();
	if (id) yield* session({ id, folder, title: undefined, origin, messages });
	else if (messages.length)
		yield { type: "failed", reason: "The session has no id." };
	else yield skipped("empty-session");
}

export const codex = {
	kind: "codex",
	detect: (names: string[]) =>
		names.some((name) => /^rollout-.*\.jsonl(\.zst)?$/.test(name)),
	parse,
} satisfies FileSource<string>;
