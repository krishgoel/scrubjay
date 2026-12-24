import type { FileSource, SourceEvent } from "@scrubjay/core";
import type { z } from "zod";
import {
	badLine,
	type content,
	jsonLines,
	MCP_ROUTINE_TOOL,
	type Message,
	refusal,
	routineRun,
	session,
	skipped,
	typed,
	unknown,
} from "../coding.ts";
import {
	answered,
	IGNORED,
	MARKERS,
	messageLine,
	question,
	queuedLine,
	SKIPPED_BLOCKS,
	toolResult,
} from "./schema.ts";

/** The questions asked so far, by tool call. */
type Asked = Map<string, string>;

/** A tool result that holds the person's own words, as those words. */
function answer(
	block: unknown,
	structured: unknown,
	asked: Asked,
): string | undefined {
	const result = toolResult.safeParse(block);
	if (!result.success) return;
	const { tool_use_id, is_error, content } = result.data;
	const picked = answered.safeParse(structured);
	// Any tool can return `answers`: only a question really asked is the person's.
	if (picked.success && !is_error && asked.has(tool_use_id)) {
		const { answers, annotations } = picked.data;
		return Object.entries(answers)
			.map(([asked, said]) => {
				const note = annotations?.[asked]?.notes;
				return `Question: ${asked}\nAnswer: ${[said].flat().join(", ")}${note ? `\nNote: ${note}` : ""}`;
			})
			.join("\n\n");
	}
	const text =
		typeof content === "string"
			? content
			: content.map((part) => part.text).join("\n");
	if (is_error) return refusal(text);
	const questions = asked.get(tool_use_id);
	return questions && `Questions:\n${questions}\n${text}`;
}

/** One message's text; whatever else it holds is marked or counted. */
function* read(
	body: z.infer<typeof content>,
	role: Message["role"],
	asked: Asked,
	structured?: unknown,
): Generator<SourceEvent, string> {
	const blocks =
		typeof body === "string" ? [{ type: "text", text: body }] : body;
	const pieces = [];
	for (const block of blocks) {
		const marker = MARKERS.get(block.type);
		const why = SKIPPED_BLOCKS.get(block.type);
		const call = question.safeParse(block);
		if (call.success)
			asked.set(
				call.data.id,
				call.data.input.questions.map((q) => q.question).join("\n"),
			);
		const said =
			block.type === "tool_result"
				? answer(block, structured, asked)
				: undefined;
		if (marker) pieces.push(marker);
		else if (said) pieces.push(said);
		else if (why) yield skipped(why);
		else if (block.type !== "text" || typeof block.text !== "string")
			yield unknown(block.type, "block:");
		else if (role === "assistant") pieces.push(block.text);
		else {
			// The harness adds its text to the person's messages only.
			const said = typed(block.text, "claude");
			if (said.skipped) yield skipped(said.skipped);
			pieces.push(said.text);
		}
	}
	return pieces.filter((piece) => piece.trim()).join("\n\n");
}

/** Whether a reply calls for the routine's work. */
const fetches = (body: z.infer<typeof content>) =>
	typeof body !== "string" &&
	body.some((block) => {
		// The name comes from the file and need not be a string.
		const { name } = block as { name?: unknown };
		return (
			block.type === "tool_use" &&
			typeof name === "string" &&
			MCP_ROUTINE_TOOL.test(name)
		);
	});

/** Why a whole line is nothing anyone said, if it is not. */
function left(line: z.infer<typeof messageLine>): string | undefined {
	if (line.isSidechain) return "sidechain";
	if (line.isCompactSummary || line.isVisibleInTranscriptOnly)
		return "compact-summary";
	if (line.isMeta) return "meta";
	if (line.isApiErrorMessage || line.message.model === "<synthetic>")
		return "api-error";
	if ((line.origin?.kind ?? "human") !== "human") return "not-typed";
	return undefined;
}

/** Why an attachment line is not a queued message. */
function unqueued(attachment: unknown, number: number): SourceEvent {
	const mode = (attachment as { commandMode?: unknown } | undefined)
		?.commandMode;
	if (mode === "prompt") return badLine(number);
	// Other queued commands are the harness reporting on itself.
	return skipped(typeof mode === "string" ? "not-typed" : "context");
}

/** One `.jsonl` file is one session. */
function* parse(text: string): Iterable<SourceEvent> {
	const messages: Message[] = [];
	const asked: Asked = new Map();
	const routine = routineRun();
	let id: string | undefined;
	let folder: string | undefined;
	let aiTitle: string | undefined;
	let customTitle: string | undefined;

	for (const { number, value, unfinished } of jsonLines(text)) {
		if (!value) {
			yield unfinished ? skipped("unfinished-line") : badLine(number);
			continue;
		}
		const { type } = value;
		if (type === "ai-title" && typeof value.aiTitle === "string") {
			aiTitle = value.aiTitle;
		} else if (
			type === "custom-title" &&
			typeof value.customTitle === "string"
		) {
			customTitle = value.customTitle;
		} else if (type === "attachment") {
			// Every attachment but a queued message is context the harness added.
			const queued = queuedLine.safeParse(value);
			if (!queued.success) {
				yield unqueued(value.attachment, number);
				continue;
			}
			const { uuid, timestamp, isSidechain, attachment } = queued.data;
			if (!isSidechain) routine.heard(attachment.prompt);
			if (isSidechain) yield skipped("sidechain");
			else if (attachment.isMeta) yield skipped("meta");
			else if ((attachment.origin?.kind ?? "human") !== "human")
				yield skipped("not-typed");
			else {
				const said = yield* read(attachment.prompt, "user", asked);
				id ??= queued.data.sessionId;
				if (said) routine.spoke();
				if (said)
					messages.push({
						id: attachment.source_uuid ?? uuid,
						role: "user",
						at: timestamp,
						text: said,
					});
			}
		} else if (type === "user" || type === "assistant") {
			const line = messageLine.safeParse(value);
			if (!line.success) {
				yield badLine(number);
				continue;
			}
			const data = line.data;
			id ??= data.sessionId;
			const why = left(data);
			const { content } = data.message;
			// A subagent's prompt is not the session's.
			if (data.type === "user" && why !== "sidechain") routine.heard(content);
			if (data.type === "assistant" && !why && fetches(content))
				routine.fetched();
			if (why) {
				yield skipped(why);
				continue;
			}
			folder ??= data.cwd;
			const said = yield* read(
				data.message.content,
				data.type,
				asked,
				data.toolUseResult,
			);
			if (said && data.type === "user") routine.spoke();
			if (said)
				messages.push({
					id: data.uuid,
					role: data.type,
					at: data.timestamp,
					text: said,
				});
		} else if (typeof type === "string" && IGNORED.has(type)) {
			yield skipped("bookkeeping");
		} else {
			yield unknown(type);
		}
	}

	if (!id && messages.length)
		yield { type: "failed", reason: "The session has no id." };
	else if (!id) yield skipped("empty-session");
	else {
		const title = customTitle ?? aiTitle;
		const origin = routine.origin();
		yield* session({ id, folder, title, origin, messages });
	}
}

export const claudeCode = {
	kind: "claude_code",
	detect: (names: string[]) => names.some((name) => name.endsWith(".jsonl")),
	parse,
} satisfies FileSource<string>;
