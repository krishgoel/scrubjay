import {
	type FileSource,
	type ImportedPart,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import {
	cleanId,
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
import { jsonFiles, leftOut } from "../files.ts";
import type { ZipEntry } from "../zip.ts";
import * as schema from "./schema.ts";

const EXPORT = /^prod-grok-backend\.json$/;
const skipped = (what: string) => unknown(`skipped:${what}`);
/** The export's other lists, none imported, and how each item is counted. */
const NOT_IMPORTED = [
	["projects", "project"],
	["tasks", "task"],
	["media_posts", "media-post"],
] as const;

/**
 * Drops citation and card markup. One pass, so an unclosed tag costs nothing; a
 * closer pairs with the nearest opener, so prose after an unfinished one stays.
 */
function clean(message: string) {
	const pieces = message.split("</grok:render>");
	const tail = pieces.pop() ?? "";
	let cards = 0;
	const kept = pieces.map((piece) => {
		const at = piece.lastIndexOf("<grok:render");
		if (at < 0) return piece;
		cards++;
		return piece.slice(0, at);
	});
	// The first line keeps its indent.
	const text = [...kept, tail].join("").replace(/^\s*\n/, "");
	return { text: text.trimEnd(), cards };
}

/** One response as a message, after counting what it leaves out. */
function* said(
	response: schema.Response,
): Generator<SourceEvent, ImportedPart> {
	const { _id, create_time, file_attachments } = response;
	const human = response.sender.toLowerCase() === "human";
	let text = response.message ?? "";
	if (response.thinking_trace) yield skipped("reasoning");
	if (!human) {
		const cleaned = clean(text);
		text = cleaned.text;
		for (let n = 0; n < cleaned.cards; n++) yield skipped("card");
	}
	const files = Array.isArray(file_attachments) ? file_attachments.length : 0;
	if (file_attachments != null && !Array.isArray(file_attachments))
		yield skipped("unreadable-attachment");
	const marker = `[${files === 1 ? "attachment" : `${files} attachments`}]`;
	text = [text, files ? marker : ""].filter(Boolean).join("\n");
	const saidAt = isoTime(create_time);
	return {
		externalId: stableId(
			[(_id as { $oid?: unknown } | null)?.$oid ?? _id],
			JSON.stringify([human, saidAt, text]),
		),
		role: human ? "user" : "assistant",
		...(saidAt && { saidAt }),
		text,
	};
}

function* conversation(raw: unknown): Generator<SourceEvent> {
	const read = schema.conversation.safeParse(raw);
	if (!read.success) {
		const loose = raw as { conversation?: { id?: unknown } } | null;
		yield failed(reasonOf(read.error), loose?.conversation?.id);
		return;
	}
	const chat = read.data.conversation;
	const given = cleanId(chat.id);
	const found: { at: number; part: ImportedPart }[] = [];
	let last = 0;
	for (const value of read.data.responses) {
		const entry = schema.entry.safeParse(value);
		if (!entry.success) {
			yield failed(`message: ${reasonOf(entry.error)}`, given);
			continue;
		}
		const from = entry.data.response.sender.toLowerCase();
		if (from !== "human" && from !== "assistant") {
			yield unknown(`role:${from}`);
			continue;
		}
		const part = yield* said(entry.data.response);
		if (!part.text) {
			yield skipped("message-without-text");
			continue;
		}
		// A message without a time stays beside the one listed before it.
		last = part.saidAt ? Date.parse(part.saidAt) : last;
		found.push({ at: last, part });
	}
	// Retries are all listed, so every message is kept, in the order it happened.
	found.sort((a, b) => a.at - b.at);
	const { parts, repeats } = uniqueParts(found.map((message) => message.part));
	for (let n = 0; n < repeats; n++) yield failed("repeated message id", given);
	const [first] = parts;
	if (!first) {
		yield skipped("thread-without-messages");
		return;
	}
	const id = given ? stableId([given], given) : `chat:${first.externalId}`;
	const startedAt =
		isoTime(chat.create_time) ??
		parts.flatMap((part) => part.saidAt ?? []).sort()[0];
	if (!startedAt) {
		yield failed("conversation has no time", id);
		return;
	}
	const endedAt = isoTime(chat.modify_time);
	yield recordEvent({
		externalId: id,
		kind: "conversation",
		title: cut(chat.title ?? "", LIMITS.title),
		// A replaced id would link nowhere.
		...(id === chat.id && {
			url: `https://grok.com/c/${encodeURIComponent(id)}`,
		}),
		startedAt,
		...(endedAt && { endedAt }),
		parts: splitParts(parts),
	});
}

export const grok: FileSource<ZipEntry[]> = {
	kind: "grok",
	detect: (names) => names.some((name) => EXPORT.test(name)),
	*parse(entries) {
		yield* leftOut(entries, EXPORT);
		for (const file of jsonFiles(entries, EXPORT)) {
			if ("event" in file) {
				yield file.event;
				continue;
			}
			const data = (file.json ?? {}) as Record<string, unknown>;
			for (const [key, what] of NOT_IMPORTED) {
				const items = data[key];
				if (Array.isArray(items)) for (const _ of items) yield skipped(what);
			}
			const list = data.conversations;
			if (!Array.isArray(list)) yield failed("not a list of conversations");
			else for (const raw of list) yield* conversation(raw);
		}
	},
};
