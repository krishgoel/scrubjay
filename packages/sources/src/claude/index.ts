import {
	type FileSource,
	type ImportedPart,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import { claudeNames, memoryOnly } from "../detect.ts";
import {
	cut,
	failed,
	isoTime,
	reasonOf,
	recordEvent,
	splitParts,
	stableId,
	uniqueParts,
	unknown,
} from "../events.ts";
import { gaps, jsonFiles, leftOut } from "../files.ts";
import type { ZipEntry } from "../zip.ts";
import { said } from "./content.ts";
import { inOrder } from "./order.ts";
import * as schema from "./schema.ts";

const CONVERSATIONS = /^conversations(-\d+)?\.json$/;

/** True when two messages answer the same one: an edit or a retry. */
function branched(messages: schema.Message[]) {
	const replies = new Map<string, unknown>();
	return messages.some(({ uuid, parent_message_uuid: parent }) => {
		if (!parent) return false;
		if (!replies.has(parent)) replies.set(parent, uuid);
		return replies.get(parent) !== uuid;
	});
}

function* conversation(raw: unknown): Generator<SourceEvent> {
	const read = schema.conversation.safeParse(raw);
	if (!read.success) {
		yield failed(reasonOf(read.error));
		return;
	}
	const chat = read.data;
	const list = chat.chat_messages ?? chat.messages;
	if (chat.mapping || !list) {
		yield failed(
			chat.mapping
				? "not a Claude conversation"
				: "conversation has no message list",
			chat.uuid,
		);
		return;
	}
	const messages: schema.Message[] = [];
	for (const value of list) {
		const message = schema.message.safeParse(value);
		if (message.success) messages.push(message.data);
		else yield failed(`message: ${reasonOf(message.error)}`, chat.uuid);
	}

	if (branched(messages)) yield unknown("branches:all-imported");

	// Edits and retries leave branches and the export does not say which one
	// was kept, so all of them are imported.
	const found: ImportedPart[] = [];
	for (const message of inOrder(messages)) {
		const { text, attachments, counted } = said(message);
		for (const what of counted) yield unknown(what);
		if (!text && !attachments.length && !counted.length)
			yield unknown("skipped:message-without-text");
		const id = stableId(
			[message.uuid],
			// Never the raw time: nested deep enough, it overflows the stack.
			JSON.stringify([
				message.sender,
				isoTime(message.created_at),
				text,
				attachments,
			]),
		);
		const role = message.sender === "human" ? "user" : "assistant";
		const saidAt = isoTime(message.created_at);
		const add = (externalId: string, text: string) =>
			found.push({ externalId, role, ...(saidAt && { saidAt }), text });
		if (text) add(id, text);
		for (const file of attachments)
			add(`${id}:attachment:${file.index}`, file.text);
	}

	const { parts, repeats } = uniqueParts(found);
	for (let n = 0; n < repeats; n++)
		yield failed("repeated message id", chat.uuid);
	const [first] = parts;
	if (!first) {
		yield unknown("skipped:thread-without-messages");
		return;
	}
	const given = typeof chat.uuid === "string" && chat.uuid;
	const id = given ? stableId([given], given) : `chat:${first.externalId}`;
	const startedAt =
		isoTime(chat.created_at) ??
		parts.flatMap((part) => part.saidAt ?? []).sort()[0];
	if (!startedAt) {
		yield failed("conversation has no time", id);
		return;
	}
	const endedAt = isoTime(chat.updated_at);
	const prompt = parts.find((part) => part.role === "user")?.text ?? "";
	yield recordEvent({
		externalId: id,
		kind: "conversation",
		title:
			cut(chat.name?.trim() ?? "", LIMITS.title) ||
			cut(prompt.split("\n")[0] ?? "", 80),
		...(id === given && {
			url: `https://claude.ai/chat/${encodeURIComponent(id)}`,
		}),
		startedAt,
		...(endedAt && { endedAt }),
		parts: splitParts(parts),
	});
}

export const claude: FileSource<ZipEntry[]> = {
	kind: "claude",
	detect: (names) => claudeNames(names) || memoryOnly(names),
	*parse(entries) {
		yield* leftOut(entries, CONVERSATIONS);
		if (memoryOnly(entries.map((entry) => entry.path))) {
			yield failed("this export holds only memory, which is not imported");
			return;
		}
		yield* gaps(entries);
		for (const file of jsonFiles(entries, CONVERSATIONS)) {
			if ("event" in file) yield file.event;
			else if (!Array.isArray(file.json))
				yield failed("not a list of conversations");
			else for (const raw of file.json) yield* conversation(raw);
		}
	},
};
