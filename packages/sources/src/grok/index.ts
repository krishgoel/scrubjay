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
import * as schema from "./schema.ts";

const EXPORT = "prod-grok-backend.json";

/** An ISO string, epoch seconds or milliseconds, or MongoDB's `$date`. */
function iso(value: unknown): string | undefined {
	const wrapped = value as { $date?: unknown; $numberLong?: unknown } | null;
	if (wrapped?.$date !== undefined) return iso(wrapped.$date);
	if (wrapped?.$numberLong !== undefined)
		return iso(Number(wrapped.$numberLong));
	const ms =
		typeof value === "number"
			? value > 1e11
				? value
				: value * 1000
			: typeof value === "string"
				? Date.parse(value)
				: Number.NaN;
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Drops citation and card markup. One pass, so an unclosed tag costs nothing. */
function clean(message: string): string {
	const pieces = message.split("</grok:render>");
	const tail = pieces.pop() ?? "";
	const kept = pieces.map((piece) => {
		const at = piece.indexOf("<grok:render");
		return at < 0 ? piece : piece.slice(0, at);
	});
	return [...kept, tail].join("").trim();
}

function* conversation(raw: unknown): Generator<SourceEvent> {
	const read = schema.conversation.safeParse(raw);
	if (!read.success) {
		const loose = raw as { conversation?: { id?: unknown } } | null;
		yield failed(reasonOf(read.error), loose?.conversation?.id);
		return;
	}
	const chat = read.data.conversation;
	const said: { at: number; part: ImportedPart }[] = [];
	for (const { response } of read.data.responses) {
		const message = schema.response.safeParse(response);
		if (!message.success) {
			yield failed(`message: ${reasonOf(message.error)}`, chat.id);
			continue;
		}
		const { _id, sender, create_time, file_attachments } = message.data;
		const from = sender.toLowerCase();
		if (from !== "human" && from !== "assistant") {
			yield unknown(`role:${from}`);
			continue;
		}
		const files = file_attachments?.length ?? 0;
		const marker = `[${files === 1 ? "attachment" : `${files} attachments`}]`;
		const text = [clean(message.data.message ?? ""), files ? marker : ""]
			.filter(Boolean)
			.join("\n");
		if (!text) {
			yield unknown("skipped:message-without-text");
			continue;
		}
		const saidAt = iso(create_time);
		said.push({
			at: saidAt ? Date.parse(saidAt) : Number.MAX_SAFE_INTEGER,
			part: {
				externalId: typeof _id === "string" ? _id : _id.$oid,
				role: from === "human" ? "user" : "assistant",
				...(saidAt && { saidAt }),
				text,
			},
		});
	}
	if (!said.length) {
		yield unknown("skipped:thread-without-messages");
		return;
	}
	// Retries are all listed, so every message is kept, in the order it happened.
	// One with no time keeps its place in the file.
	if (said.every((entry) => entry.part.saidAt))
		said.sort((a, b) => a.at - b.at);
	const startedAt = iso(chat.create_time) ?? said[0]?.part.saidAt;
	if (!startedAt) {
		yield failed("conversation has no time", chat.id);
		return;
	}
	const endedAt = iso(chat.modify_time);
	yield recordEvent({
		externalId: chat.id,
		kind: "conversation",
		title: (chat.title ?? "").slice(0, LIMITS.title),
		url: `https://grok.com/c/${encodeURIComponent(chat.id)}`,
		startedAt,
		...(endedAt && { endedAt }),
		parts: said.flatMap((entry) => splitPart(entry.part)),
	});
}

export const grok: FileSource<ZipEntry[]> = {
	kind: "grok",
	detect: (names) => names.includes(EXPORT),
	*parse(entries) {
		for (const file of jsonFiles(entries, /^prod-grok-backend\.json$/)) {
			if ("event" in file) {
				yield file.event;
				continue;
			}
			const list = (file.json as { conversations?: unknown } | null)
				?.conversations;
			if (!Array.isArray(list)) yield failed("not a list of conversations");
			else for (const raw of list) yield* conversation(raw);
		}
	},
};
