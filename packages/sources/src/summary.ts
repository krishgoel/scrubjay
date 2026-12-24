/**
 * What parsed events come to, as counts: the dry run prints them and the app's
 * preview shows them.
 */
import type { SourceEvent } from "@scrubjay/core";

/** Type names the parsers made up themselves; any other came from the file. */
const OURS =
	/^(skipped:|broken-branch:|branches:|text-differs-|block:unreadable$|part:unreadable$)/;
/** An id a parser made because the file's was missing or unusable. */
const MADE = /^(sha256|chat):/;

export function summarize(events: Iterable<SourceEvent>) {
	const counts = new Map<string, number>();
	const count = (key: string, by = 1) =>
		counts.set(key, (counts.get(key) ?? 0) + by);
	/** Each chat id, and how often it was seen. */
	const chats = new Map<string, number>();
	/** The chat each message id was first seen in. */
	const messages = new Map<string, string>();
	const inSeveral = new Set<string>();
	let from: string | undefined;
	let to: string | undefined;
	const date = (time: string) => {
		const at = new Date(time).toISOString();
		if (!from || at < from) from = at;
		if (!to || at > to) to = at;
	};
	count("chats with no text", 0);
	count("chats with no message times", 0);
	count("chat ids made up", 0);
	count("message ids made up", 0);

	for (const event of events) {
		if (event.type === "failed") count(`failed: ${event.reason}`);
		else if (event.type === "unknown") {
			// ChatGPT says so itself: a node's key looks like any other id.
			if (event.what === "made-id:from-node") count("message ids made up");
			else count(OURS.test(event.what) ? event.what : "unrecognised types");
			if (event.what === "skipped:thread-without-messages")
				count("chats with no text");
		} else if (event.type === "record") {
			const { record } = event;
			count(`chats: ${record.kind}`);
			chats.set(record.externalId, (chats.get(record.externalId) ?? 0) + 1);
			if (MADE.test(record.externalId)) count("chat ids made up");
			date(record.startedAt);
			if (record.endedAt) date(record.endedAt);
			if (record.parts.every((part) => !part.text.trim()))
				count("chats with no text");
			if (record.parts.every((part) => !part.saidAt))
				count("chats with no message times");
			for (const part of record.parts) {
				count(`message parts: ${part.role}`);
				const id = part.externalId;
				const chat = messages.get(id);
				if (chat === undefined) messages.set(id, record.externalId);
				else if (chat !== record.externalId) inSeveral.add(id);
				if (MADE.test(id)) count("message ids made up");
				if (part.saidAt) date(part.saidAt);
			}
		}
	}
	count(
		"chat ids that repeat",
		[...chats.values()].filter((seen) => seen > 1).length,
	);
	// The parsers give a repeat another id, so they are asked rather than the ids.
	count(
		"message ids repeated within one chat (a problem)",
		counts.get("failed: repeated message id") ?? 0,
	);
	count(
		"message ids found in more than one chat (not a problem)",
		inSeveral.size,
	);
	return { counts, chats, messages, from, to };
}

const TOOLS = "tool steps and results";
const HIDDEN = "hidden instructions and settings";
const MEDIA = "pictures, audio and other media";
const ATTACHED = "attachments with no readable text";
const DAMAGED = "damaged entries";
const OTHER_FILES =
	"other files and data, such as projects and account details";
const UNKNOWN_KIND = "items of a kind Scrubjay doesn't read";
const UNREAD = "entries that couldn't be read";

/** Each sentence is read after a number. Only these are ever shown. */
const LEFT_OUT: [RegExp, string][] = [
	[/^skipped:other-branch$/, "messages from other versions of a chat"],
	[/^skipped:thread-without-messages$/, "chats with nothing said in them"],
	[/^skipped:message-without-text$/, "messages with no words"],
	[
		/^skipped:(tool-|search-result|canvas-edit|document-edit|widget|task)/,
		TOOLS,
	],
	[/^skipped:reasoning$/, "pieces of the AI's reasoning"],
	[/^skipped:(custom-|hidden-|injected-|token-)/, HIDDEN],
	[/^skipped:(voice-|asset|media-|unreadable-image|card)/, MEDIA],
	[/^skipped:(attachment-|nameless-|unreadable-(attachment|file))/, ATTACHED],
	[/^(skipped:unreadable-node|block:unreadable|part:unreadable)$/, DAMAGED],
	[/^skipped:(unread-file:|other-data|project$)/, OTHER_FILES],
	[/^(skipped:|unrecognised types$)/, UNKNOWN_KIND],
];
const FAILED: [RegExp, string][] = [
	[/^repeated message id$/, "messages that repeat another's id"],
	[/^conversation has no time$/, "chats with no date"],
	[
		/^conversation (is too deep|has no current)/,
		"chats that couldn't be followed",
	],
	[/^a numbered /, "gaps where part of a split export is missing"],
	[/^no conversations file/, "exports with no conversations file"],
	[/holds only memory/, "memory exports, which aren't imported yet"],
	[/^no message has a time/, "files whose format may have changed"],
	[/^One of the ZIPs/, "ZIPs with nothing that can be imported"],
	[/^ZIP entry skipped/, "files in the ZIP that were unsafe to open"],
	[/(?:)/, UNREAD],
];

function inWords(of: [string, number][], words: [RegExp, string][]) {
	const said = new Map<string, number>();
	for (const [key, count] of of) {
		const [, reason] = words.find(([match]) => match.test(key)) ?? [];
		if (reason) said.set(reason, (said.get(reason) ?? 0) + count);
	}
	return [...said].map(([reason, count]) => ({ reason, count }));
}

/** What a summary's counts left out and could not read, in plain words. */
export const leftOut = (counts: Map<string, number>) =>
	inWords([...counts], LEFT_OUT);
export const failures = (counts: Map<string, number>) =>
	inWords(
		[...counts].flatMap(([key, count]) =>
			key.startsWith("failed: ") ? [[key.slice(8), count]] : [],
		),
		FAILED,
	);
