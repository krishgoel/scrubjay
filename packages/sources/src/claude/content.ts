import type { z } from "zod";
import * as schema from "./schema.ts";

/** Tools whose input is a document Claude wrote for the user. */
const WRITES = new Set(["artifacts", "create_file", "Write"]);
const EDITS = new Set([
	"str_replace",
	"str_replace_editor",
	"str_replace_based_edit_tool",
	"Edit",
	"MultiEdit",
]);
/** Block types that are not conversation, and how each is counted. */
const NOT_CHAT = new Map([
	["thinking", "reasoning"],
	["redacted_thinking", "reasoning"],
	["tool_result", "tool-result"],
	["injected_prompt_block", "injected-context"],
	["token_budget", "token-budget"],
]);
/** What `text` holds in place of each block it cannot show. */
const PLACEHOLDER =
	/```\s*This block is not supported on your current device yet\.\s*```/g;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** The document a tool call wrote, or how to count the call. */
function document(block: z.infer<typeof schema.block>) {
	const name = block.name ?? "";
	const input = schema.written.safeParse(block.input).data;
	if (EDITS.has(name) || (name === "artifacts" && input?.command === "update"))
		return { skipped: "document-edit" };
	const text = WRITES.has(name) && (input?.content || input?.file_text);
	if (text) return { text };
	return { skipped: /widget/i.test(name) ? "widget" : "tool-call" };
}

/** A field that should be a list. `what` is counted when it is something else. */
function entries(value: unknown, what: string, counted: string[]): unknown[] {
	if (Array.isArray(value)) return value;
	if (value != null) counted.push(what);
	return [];
}

/** The message's words and written documents, and what to count. */
export function said(message: schema.Message) {
	const pieces: string[] = [];
	const documents: string[] = [];
	const spoken: string[] = [];
	const counted: string[] = [];
	let words = "";
	if (typeof message.text === "string")
		words = message.text.replace(PLACEHOLDER, "");
	else if (message.text != null) counted.push("block:unreadable");
	const content =
		typeof message.content === "string"
			? [{ type: "text", text: message.content }]
			: entries(message.content, "block:unreadable", counted);

	for (const value of content) {
		const block = schema.block.safeParse(value).data;
		if (!block) counted.push("block:unreadable");
		else if (block.type === "text" || block.type === "voice_note") {
			if (typeof block.text !== "string") {
				if (block.text != null) counted.push("block:unreadable");
				continue;
			}
			if (!block.text.trim()) continue;
			spoken.push(block.text);
			pieces.push(block.text);
		} else if (block.type === "tool_use") {
			const { text, skipped } = document(block);
			if (text) {
				documents.push(text);
				pieces.push(text);
			} else counted.push(`skipped:${skipped}`);
		} else {
			const skipped = NOT_CHAT.get(block.type);
			counted.push(skipped ? `skipped:${skipped}` : `block:${block.type}`);
			// Only a copy at the start: the same letters later are the reply's.
			const start = words.trimStart();
			if (block.thinking && start.startsWith(block.thinking))
				words = start.slice(block.thinking.length);
		}
	}

	// The two should say the same. Where they do not, no words are dropped.
	const [a, b] = [flat(spoken.join("\n")), flat(words)];
	let all = pieces;
	if (!a) all = [words.trim(), ...documents];
	else if (b && a !== b) {
		counted.push("text-differs-from-content");
		if (b.includes(a)) all = [words.trim(), ...documents];
		else if (!a.includes(b)) all = [...pieces, words.trim()];
	}

	const names = new Set<string>();
	const attachments: { index: number; text: string }[] = [];
	const inline = new Set<string>();
	const given = entries(
		message.attachments,
		"skipped:unreadable-attachment",
		counted,
	);
	for (const [index, value] of given.entries()) {
		const item = schema.attachment.safeParse(value).data;
		if (!item) counted.push("skipped:unreadable-attachment");
		else if (item.extracted_content) {
			if (item.file_name) inline.add(item.file_name);
			attachments.push({
				index,
				text: `[attachment: ${item.file_name || "pasted text"}]\n${item.extracted_content}`,
			});
		} else if (item.file_name) {
			names.add(item.file_name);
			counted.push("skipped:attachment-without-text");
		} else counted.push("skipped:nameless-file");
	}
	// A pasted document appears in both lists. Its name is only left out here
	// if its text is kept as an attachment.
	for (const value of entries(
		message.files,
		"skipped:unreadable-file",
		counted,
	)) {
		const name = schema.file.safeParse(value).data?.file_name;
		if (!name) counted.push("skipped:nameless-file");
		else if (!inline.has(name)) names.add(name);
	}
	all = all.concat(Array.from(names, (name) => `[file: ${name}]`));

	return {
		text: all.filter(Boolean).join("\n").trim(),
		attachments,
		counted,
	};
}
