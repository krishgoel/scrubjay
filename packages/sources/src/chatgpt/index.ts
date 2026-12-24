import {
	type FileSource,
	type ImportedPart,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import { chatgptNames } from "../detect.ts";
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
import { gaps, jsonFiles, leftOut } from "../files.ts";
import type { ZipEntry } from "../zip.ts";
import { said } from "./content.ts";
import * as schema from "./schema.ts";
import { branch, type Node, nodes } from "./tree.ts";

const CONVERSATIONS = /^conversations(-\d+)?\.json$/;

const skipped = (what: string) => unknown(`skipped:${what}`);

const sentAt = (node: Node) => {
	const message = node.message as { create_time?: unknown } | null | undefined;
	return Date.parse(isoTime(message?.create_time) ?? "") || 0;
};

function* conversation(raw: unknown): Generator<SourceEvent> {
	const read = schema.conversation.safeParse(raw);
	if (!read.success) {
		yield failed(reasonOf(read.error));
		return;
	}
	const chat = read.data;
	const tree = nodes(chat.mapping);
	const path = branch(tree, chat.current_node, sentAt);
	const ids = [chat.conversation_id, chat.id];
	const given = ids.find((id) => id);
	if (!path) {
		yield failed("conversation is too deep", given);
		return;
	}
	const messages = [...tree].filter(([, node]) => node.message);
	if (!path.length && messages.length) {
		yield failed("conversation has no current message", given);
		return;
	}
	const kept = new Set(path);
	for (const [node] of messages)
		if (!kept.has(node)) yield skipped("other-branch");

	const found: ImportedPart[] = [];
	for (const node of path) {
		const value = tree.get(node)?.message;
		if (!value) continue;
		const message = schema.message.safeParse(value);
		if (!message.success) {
			yield failed(`message: ${reasonOf(message.error)}`, given);
			continue;
		}
		const result = said(message.data);
		for (const why of result.skipped) yield skipped(why);
		for (const type of result.unknown) yield unknown(type);
		if (!result.text) continue;
		const saidAt = isoTime(message.data.create_time);
		found.push({
			externalId: stableId([message.data.id, node], node),
			role: message.data.author.role === "user" ? "user" : "assistant",
			...(saidAt && { saidAt }),
			text: result.text,
		});
	}
	const { parts, repeats } = uniqueParts(found);
	for (let n = 0; n < repeats; n++) yield failed("repeated message id", given);
	const first = parts[0];
	if (!first) {
		yield skipped("thread-without-messages");
		return;
	}
	// With no id of its own, a chat is known by its first message.
	const externalId = stableId(given ? ids : [`chat:${first.externalId}`], "");
	const endedAt = isoTime(chat.update_time);
	const startedAt =
		isoTime(chat.create_time) ??
		parts.flatMap((part) => part.saidAt ?? []).sort()[0];
	if (!startedAt) {
		yield failed("conversation has no time", externalId);
		return;
	}
	yield recordEvent({
		externalId,
		kind: "conversation",
		title: cut(chat.title ?? "", LIMITS.title),
		...(given && {
			url: `https://chatgpt.com/c/${encodeURIComponent(externalId.toWellFormed())}`,
		}),
		startedAt,
		...(endedAt && { endedAt }),
		// Other gizmo ids are custom GPTs, not projects.
		...(chat.gizmo_id?.startsWith("g-p-") && {
			projectHint: { externalId: cut(chat.gizmo_id, LIMITS.externalId) },
		}),
		parts: parts.flatMap(splitPart),
	});
}

export const chatgpt: FileSource<ZipEntry[]> = {
	kind: "chatgpt",
	detect: chatgptNames,
	*parse(entries) {
		yield* leftOut(entries, CONVERSATIONS);
		yield* gaps(entries);
		for (const file of jsonFiles(entries, CONVERSATIONS)) {
			if ("event" in file) {
				yield file.event;
				continue;
			}
			const list = Array.isArray(file.json)
				? file.json
				: (file.json as { conversations?: unknown } | null)?.conversations;
			if (!Array.isArray(list)) yield failed("not a list of conversations");
			else for (const raw of list) yield* conversation(raw);
		}
	},
};
