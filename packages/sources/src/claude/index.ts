import {
	type FileSource,
	type ImportedPart,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import { failed, reasonOf, recordEvent, unknown } from "../events.ts";
import { jsonFiles } from "../files.ts";
import type { ZipEntry } from "../zip.ts";
import * as schema from "./schema.ts";

/** Reasoning, tool traffic and context claude.ai added itself. */
const NOT_CHAT = new Set([
	"thinking",
	"redacted_thinking",
	"tool_result",
	"injected_prompt_block",
	"token_budget",
]);
/** Tools whose input is a document Claude wrote for the user. */
const WRITES = new Set(["artifacts", "create_file", "Write"]);

/** The message's words, any written documents, and the types to count. */
function said(message: schema.Message) {
	const pieces: string[] = [];
	const unknown: string[] = [];
	let spoke = false;
	for (const block of message.content ?? []) {
		if (block.type === "text" || block.type === "voice_note") {
			spoke = true;
			pieces.push(block.text ?? "");
		} else if (block.type === "tool_use") {
			if (WRITES.has(block.name ?? ""))
				pieces.push(block.input?.content ?? block.input?.file_text ?? "");
		} else if (!NOT_CHAT.has(block.type)) unknown.push(`block:${block.type}`);
	}
	if (!spoke) pieces.unshift(message.text ?? "");
	// A pasted document appears in both lists; its text is in the attachment.
	const attached = new Set(message.attachments?.map((a) => a.file_name));
	for (const file of message.files ?? [])
		if (file.file_name && !attached.has(file.file_name))
			pieces.push(`[file: ${file.file_name}]`);
	return { text: pieces.filter(Boolean).join("\n").trim(), unknown };
}

function* conversation(raw: unknown): Generator<SourceEvent> {
	const read = schema.conversation.safeParse(raw);
	if (!read.success) {
		yield failed(
			reasonOf(read.error),
			(raw as { uuid?: unknown } | null)?.uuid,
		);
		return;
	}
	const chat = read.data;
	const messages: schema.Message[] = [];
	for (const value of chat.chat_messages) {
		const message = schema.message.safeParse(value);
		if (message.success) messages.push(message.data);
		else yield failed(`message: ${reasonOf(message.error)}`, chat.uuid);
	}
	// Edits and retries leave branches and the export does not say which one
	// was kept, so all of them are imported in the order they happened.
	messages.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

	const parts: ImportedPart[] = [];
	for (const message of messages) {
		const role = message.sender === "human" ? "user" : "assistant";
		const add = (externalId: string, text: string) =>
			parts.push({ externalId, role, saidAt: message.created_at, text });
		const { text, unknown: types } = said(message);
		for (const type of types) yield unknown(type);
		if (text) add(message.uuid, text);
		for (const [index, file] of (message.attachments ?? []).entries()) {
			if (!file.extracted_content) continue;
			const body = `[attachment: ${file.file_name || "pasted text"}]\n${file.extracted_content}`;
			// One oversized paste must not cost the whole chat.
			if (body.length > LIMITS.partText)
				yield failed("attachment is too long", chat.uuid);
			else add(`${message.uuid}:attachment:${index}`, body);
		}
	}
	if (!parts.length) return;
	const prompt = parts.find((part) => part.role === "user")?.text ?? "";
	yield recordEvent({
		externalId: chat.uuid,
		kind: "conversation",
		title: (chat.name || prompt.split("\n")[0] || "").slice(0, 80),
		url: `https://claude.ai/chat/${encodeURIComponent(chat.uuid)}`,
		startedAt: chat.created_at,
		...(chat.updated_at && { endedAt: chat.updated_at }),
		parts,
	});
}

export const claude: FileSource<ZipEntry[]> = {
	kind: "claude",
	// Both exports hold conversations.json; only ChatGPT's comes with these.
	detect: (names) =>
		names.includes("conversations.json") &&
		!names.some((name) => name === "chat.html" || name === "user.json"),
	*parse(entries) {
		for (const file of jsonFiles(entries, /^conversations\.json$/)) {
			if ("event" in file) yield file.event;
			else if (!Array.isArray(file.json))
				yield failed("not a list of conversations");
			else for (const raw of file.json) yield* conversation(raw);
		}
	},
};
