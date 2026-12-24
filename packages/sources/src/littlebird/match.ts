import type { ImportedPart, ImportedRecord } from "@scrubjay/core";

// Littlebird gives imported chats new ids but keeps each message's original
// time, so a chat is recognised by one of the user's messages: same words, same
// moment. See FORMAT.md.
const WINDOW_MS = 1000;
const words = (part: ImportedPart) => part.text.replace(/\s+/g, " ").trim();
const said = (record: ImportedRecord) =>
	record.parts.flatMap((part) =>
		part.role === "user" && part.saidAt && words(part)
			? [{ words: words(part), at: Date.parse(part.saidAt) }]
			: [],
	);

/** Littlebird external id to ChatGPT external id, for chats held by both. */
export function matchChats(
	littlebird: Iterable<ImportedRecord>,
	chatgpt: Iterable<ImportedRecord>,
): Map<string, string> {
	const index = new Map<string, { at: number; id: string }[]>();
	for (const record of chatgpt)
		for (const { words, at } of said(record)) {
			const same = index.get(words);
			if (same) same.push({ at, id: record.externalId });
			else index.set(words, [{ at, id: record.externalId }]);
		}
	const matches = new Map<string, string>();
	for (const record of littlebird)
		for (const { words, at } of said(record)) {
			const found = index
				.get(words)
				?.find((other) => Math.abs(other.at - at) <= WINDOW_MS);
			if (!found) continue;
			matches.set(record.externalId, found.id);
			break;
		}
	return matches;
}
