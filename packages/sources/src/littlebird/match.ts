import type { ImportedPart, ImportedRecord } from "@scrubjay/core";
import { cleanMarkers } from "../markers.ts";

// Littlebird gives imported chats new ids but keeps each message's original
// time, so a message is recognised by the same words from the same side at the
// same moment. See FORMAT.md.
const WINDOW_MS = 1000;

export interface ChatMatch {
	chatgpt: string;
	/** Littlebird part ids the ChatGPT copy lacks, so they are not lost. */
	missing: string[];
}

/** Stand-ins for files, which the two sources write differently. */
const MARKERS = /\[(image|attachment|\d+ attachments|file: [^\]\n]{0,300})\]/g;

function key(part: ImportedPart) {
	const words = cleanMarkers(part.text)
		.replace(MARKERS, " ")
		.replace(/\s+/g, " ")
		.trim();
	return words && part.saidAt ? `${part.role}\n${words}` : undefined;
}

const time = (part: ImportedPart) => Date.parse(part.saidAt ?? "");

/** The entry with the highest score, or none if two share it. */
function best<T>(entries: T[], score: (entry: T) => number): T | undefined {
	const top = Math.max(...entries.map(score));
	const winners = entries.filter((entry) => score(entry) === top);
	return winners.length === 1 ? winners[0] : undefined;
}

/**
 * Littlebird external id to the ChatGPT chat holding the same conversation: the
 * one sharing the most messages. Each ChatGPT chat is matched at most once, and
 * a tie matches nothing.
 */
export function matchChats(
	littlebird: Iterable<ImportedRecord>,
	chatgpt: Iterable<ImportedRecord>,
): Map<string, ChatMatch> {
	const index = new Map<string, { at: number; chat: string; part: string }[]>();
	for (const record of chatgpt)
		for (const part of record.parts) {
			const words = key(part);
			if (!words) continue;
			const list = index.get(words) ?? [];
			index.set(words, list);
			list.push({
				at: time(part),
				chat: record.externalId,
				part: part.externalId,
			});
		}

	for (const list of index.values()) list.sort((a, b) => a.at - b.at);

	type Claim = { ours: string; chat: string; missing: string[]; score: number };
	const claims = new Map<string, Claim[]>();
	for (const record of littlebird) {
		const shared = new Map<
			string,
			{ ours: Set<string>; theirs: Set<string>; asked: boolean }
		>();
		// In time order, each taking the earliest copy still free, pairs the most.
		for (const part of [...record.parts].sort((a, b) => time(a) - time(b))) {
			const words = key(part);
			if (!words) continue;
			const at = time(part);
			for (const other of index.get(words) ?? []) {
				if (Math.abs(other.at - at) > WINDOW_MS) continue;
				const found = shared.get(other.chat) ?? {
					ours: new Set(),
					theirs: new Set(),
					asked: false,
				};
				shared.set(other.chat, found);
				// One message of theirs answers for one of ours.
				if (found.ours.has(part.externalId) || found.theirs.has(other.part))
					continue;
				found.ours.add(part.externalId);
				found.theirs.add(other.part);
				found.asked ||= part.role === "user";
			}
		}
		// Two answers alike are no proof; something the user said must match.
		const winner = best(
			[...shared].filter(([, found]) => found.asked),
			([, found]) => found.ours.size,
		);
		if (!winner) continue;
		const [chat, found] = winner;
		const list = claims.get(chat) ?? [];
		claims.set(chat, list);
		list.push({
			ours: record.externalId,
			chat,
			score: found.ours.size,
			missing: record.parts
				.map((part) => part.externalId)
				.filter((id) => !found.ours.has(id)),
		});
	}

	const matches = new Map<string, ChatMatch>();
	for (const list of claims.values()) {
		const claim = best(list, (entry) => entry.score);
		if (claim)
			matches.set(claim.ours, { chatgpt: claim.chat, missing: claim.missing });
	}
	return matches;
}
