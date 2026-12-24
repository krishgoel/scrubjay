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
/** The export's other keys that have a name of their own when counted. */
const NAMED = new Map([
	["projects", "project"],
	["tasks", "task"],
	["media_posts", "media-post"],
]);

/** How many things a value holds: a list's or object's entries, else one. */
function size(value: unknown): number {
	if (value == null || value === "") return 0;
	if (typeof value !== "object") return 1;
	return Object.keys(value).length;
}

interface Timed {
	/** Its own time, or the one of the message listed before it. */
	at: number;
	part: ImportedPart;
}

/**
 * By time. At a shared time, answers listed before their question are put after
 * it, unless a question of that time, or one still unanswered, came before.
 */
function inOrder(messages: Timed[]): ImportedPart[] {
	messages.sort((a, b) => a.at - b.at);
	const ordered: ImportedPart[] = [];
	let askedAt: string | undefined;
	for (let i = 0; i < messages.length; i++) {
		const { part } = messages[i] as Timed;
		const tied = (role: string, index: number) => {
			const other = messages[index]?.part;
			return other?.role === role && other.saidAt === part.saidAt;
		};
		// An answer right after a question is that question's, so it stays.
		const open = ordered.at(-1)?.role === "user";
		if (
			part.role === "assistant" &&
			part.saidAt &&
			part.saidAt !== askedAt &&
			!open
		) {
			// Taken as one run, so it is only walked once.
			let end = i + 1;
			while (tied("assistant", end)) end++;
			const question = tied("user", end) ? messages[end]?.part : undefined;
			if (question) {
				ordered.push(question);
				askedAt = question.saidAt;
			}
			for (; i < end; i++) ordered.push((messages[i] as Timed).part);
			// The loop steps past the question, or back to what follows the run.
			if (!question) i--;
		} else {
			ordered.push(part);
			if (part.role === "user") askedAt = part.saidAt;
		}
	}
	return ordered;
}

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
	const unread = [
		["reasoning", response.thinking_trace ? 1 : 0],
		["reasoning", size(response.agent_thinking_traces)],
		["tool-step", size(response.steps)],
		["search-result", size(response.web_search_results)],
	] as const;
	for (const [what, count] of unread)
		for (let n = 0; n < count; n++) yield skipped(what);
	if (!human) {
		const cleaned = clean(text);
		text = cleaned.text;
		for (let n = 0; n < cleaned.cards; n++) yield skipped("card");
	}
	const files = Array.isArray(file_attachments) ? file_attachments.length : 0;
	if (file_attachments != null && !Array.isArray(file_attachments))
		yield skipped("unreadable-attachment");
	const marker = `[${files === 1 ? "attachment" : `${files} attachments`}]`;
	const made = response.generated_image_urls;
	const images = Array.isArray(made) ? made.map(() => "[image]") : [];
	if (made != null && !Array.isArray(made)) yield skipped("unreadable-image");
	text = [text, files ? marker : "", ...images].filter(Boolean).join("\n");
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

/** How many messages a file held, and how many had what we look for. */
interface Seen {
	messages: number;
	worded: number;
	timed: number;
}

function* conversation(raw: unknown, seen: Seen): Generator<SourceEvent> {
	const read = schema.conversation.safeParse(raw);
	if (!read.success) {
		const loose = raw as { conversation?: { id?: unknown } } | null;
		yield failed(reasonOf(read.error), loose?.conversation?.id);
		return;
	}
	const chat = read.data.conversation;
	const given = cleanId(chat.id);
	const found: Timed[] = [];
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
		seen.messages++;
		if (part.text) seen.worded++;
		if (part.saidAt) seen.timed++;
		if (!part.text) {
			yield skipped("message-without-text");
			continue;
		}
		// A message without a time stays beside the one listed before it.
		last = part.saidAt ? Date.parse(part.saidAt) : last;
		found.push({ at: last, part });
	}
	const { parts, repeats } = uniqueParts(inOrder(found));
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
	// `modify_time` can lag behind the newest message.
	const endedAt = [
		isoTime(chat.modify_time),
		...parts.map((part) => part.saidAt),
	]
		.filter((time) => time !== undefined)
		.sort()
		.at(-1);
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
			for (const [key, value] of Object.entries(data)) {
				if (key === "conversations") continue;
				const what = NAMED.get(key) ?? "other-data";
				for (let n = size(value); n > 0; n--) yield skipped(what);
			}
			const list = data.conversations;
			if (!Array.isArray(list)) yield failed("not a list of conversations");
			else {
				const seen = { messages: 0, worded: 0, timed: 0 };
				for (const raw of list) yield* conversation(raw, seen);
				// A renamed field would otherwise import as quietly empty chats.
				if (seen.worded * 2 < seen.messages)
					yield failed(
						"most messages have no text: the export's format may differ",
					);
				if (seen.messages && !seen.timed)
					yield failed("no message has a time: the export's format may differ");
			}
		}
	},
};
