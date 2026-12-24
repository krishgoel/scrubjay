import type { FileSource, ImportedPart, SourceEvent } from "@scrubjay/core";
import { claudeNames } from "../detect.ts";
import {
	cut,
	failed,
	isoTime,
	reasonOf,
	recordEvent,
	splitPart,
	stableId,
	uniqueParts,
	unknown,
} from "../events.ts";
import { jsonFiles, leftOut } from "../files.ts";
import type { ZipEntry } from "../zip.ts";
import { said } from "./content.ts";
import { inOrder } from "./order.ts";
import * as schema from "./schema.ts";

const CONVERSATIONS = /^conversations\.json$/;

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

	// Edits and retries leave branches and the export does not say which one
	// was kept, so all of them are imported.
	const found: ImportedPart[] = [];
	for (const message of inOrder(messages)) {
		const { text, attachments, counted } = said(message);
		for (const what of counted) yield unknown(what);
		const id = stableId(
			[message.uuid],
			JSON.stringify([message.sender, message.created_at, text]),
		);
		const role = message.sender === "human" ? "user" : "assistant";
		const saidAt = isoTime(message.created_at);
		const add = (externalId: string, text: string) =>
			found.push(
				...splitPart({
					externalId,
					role,
					...(saidAt && { saidAt }),
					text,
				}),
			);
		if (text) add(id, text);
		for (const file of attachments)
			add(`${id}:attachment:${file.index}`, file.text);
	}

	const { parts, repeats } = uniqueParts(found);
	if (repeats) yield failed("repeated message id", chat.uuid);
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
		title: cut(chat.name || prompt.split("\n")[0] || "", 80),
		...(id === given && {
			url: `https://claude.ai/chat/${encodeURIComponent(id)}`,
		}),
		startedAt,
		...(endedAt && { endedAt }),
		parts,
	});
}

export const claude: FileSource<ZipEntry[]> = {
	kind: "claude",
	detect: claudeNames,
	*parse(entries) {
		yield* leftOut(entries, CONVERSATIONS);
		for (const file of jsonFiles(entries, CONVERSATIONS)) {
			if ("event" in file) yield file.event;
			else if (!Array.isArray(file.json))
				yield failed("not a list of conversations");
			else for (const raw of file.json) yield* conversation(raw);
		}
	},
};
