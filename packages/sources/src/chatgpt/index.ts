import {
	type FileSource,
	type ImportedPart,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import {
	failed,
	reasonOf,
	recordEvent,
	splitPart,
	unknown,
} from "../events.ts";
import { jsonFiles } from "../files.ts";
import type { ZipEntry } from "../zip.ts";
import { said } from "./content.ts";
import * as schema from "./schema.ts";

/** Far beyond any real chat; a longer chain is hostile. */
const MAX_DEPTH = 100_000;
const CONVERSATIONS = /^conversations(-\d+)?\.json$/;

function iso(time: number | string | null | undefined): string | undefined {
	if (time === null || time === undefined) return;
	const ms =
		typeof time === "string"
			? Date.parse(time)
			: time > 1e11
				? time
				: time * 1000;
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The branch the user last saw, oldest first; null if it is too long. */
function branch({ mapping, current_node }: schema.Conversation) {
	const has = (id: string) => Object.hasOwn(mapping, id);
	let id = current_node && has(current_node) ? current_node : undefined;
	if (!id) {
		// No current node: end at the newest leaf, which is the last one listed.
		const parents = new Set(Object.values(mapping).map((node) => node.parent));
		id = Object.keys(mapping)
			.reverse()
			.find((key) => !parents.has(key));
	}
	const seen = new Set<string>();
	while (id && has(id) && !seen.has(id)) {
		if (seen.size >= MAX_DEPTH) return null;
		seen.add(id);
		id = mapping[id]?.parent ?? undefined;
	}
	return [...seen].reverse();
}

function* conversation(raw: unknown): Generator<SourceEvent> {
	const read = schema.conversation.safeParse(raw);
	const loose = raw as { id?: unknown; conversation_id?: unknown } | null;
	if (!read.success) {
		yield failed(reasonOf(read.error), loose?.conversation_id ?? loose?.id);
		return;
	}
	const chat = read.data;
	const id = chat.conversation_id ?? chat.id;
	if (!id) {
		yield failed("conversation has no id");
		return;
	}
	const path = branch(chat);
	if (!path) {
		yield failed("conversation is too deep", id);
		return;
	}
	const parts: ImportedPart[] = [];
	for (const node of path) {
		const value = chat.mapping[node]?.message;
		if (!value) continue;
		const message = schema.message.safeParse(value);
		if (!message.success) {
			yield failed(`message: ${reasonOf(message.error)}`, id);
			continue;
		}
		const { text, unknown: types } = said(message.data);
		for (const type of types) yield unknown(type);
		if (!text) continue;
		const saidAt = iso(message.data.create_time);
		parts.push(
			...splitPart({
				externalId: message.data.id ?? node,
				role: message.data.author.role === "user" ? "user" : "assistant",
				...(saidAt && { saidAt }),
				text,
			}),
		);
	}
	if (!parts.length) return;
	const startedAt = iso(chat.create_time) ?? parts[0]?.saidAt;
	if (!startedAt) {
		yield failed("conversation has no time", id);
		return;
	}
	const endedAt = iso(chat.update_time);
	yield recordEvent({
		externalId: id,
		kind: "conversation",
		title: (chat.title ?? "").slice(0, LIMITS.title),
		url: `https://chatgpt.com/c/${encodeURIComponent(id)}`,
		startedAt,
		...(endedAt && { endedAt }),
		// Other gizmo ids are custom GPTs, not projects.
		...(chat.gizmo_id?.startsWith("g-p-") && {
			projectHint: { externalId: chat.gizmo_id },
		}),
		parts,
	});
}

export const chatgpt: FileSource<ZipEntry[]> = {
	kind: "chatgpt",
	// Claude exports hold conversations.json too, so that name alone is not enough.
	detect: (names) =>
		names.some((name) => CONVERSATIONS.test(name)) &&
		names.some(
			(name) =>
				name === "chat.html" ||
				name === "user.json" ||
				name === "export_manifest.json" ||
				/^conversations-\d+\.json$/.test(name),
		),
	*parse(entries) {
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
