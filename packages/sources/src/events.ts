import { createHash } from "node:crypto";
import {
	type ImportedPart,
	importedNote,
	importedRecord,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import type { z } from "zod";

/** Slices without leaving half of a character behind. */
export function cut(text: string, max: number): string {
	const piece = text.slice(0, max);
	return /[\ud800-\udbff]$/.test(piece) ? piece.slice(0, -1) : piece;
}

/** Postgres refuses NUL and unpaired surrogates, and would lose the record. */
function storable(value: unknown): unknown {
	if (typeof value === "string") return clean(value);
	if (Array.isArray(value)) return value.map(storable);
	if (value === null || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, entry]) => [key, storable(entry)]),
	);
}

/**
 * Names fields and rules only: a reason never carries a value from the file.
 * Schemas must not validate keys the file chose, or a path would quote one.
 */
export const reasonOf = (error: z.ZodError) =>
	cut(
		error.issues
			.slice(0, 3)
			.map((issue) => `${issue.path.join(".") || "value"}: ${issue.code}`)
			.join("; "),
		200,
	);

/** Room under the limit for the suffix of a split part. */
const MAX_ID = LIMITS.externalId - 20;

const clean = (text: string) => text.replaceAll("\0", "").toWellFormed();

/** An id as it will be stored; "" when there is none. */
export const cleanId = (id: unknown) =>
	typeof id === "string" ? clean(id) : "";

/**
 * The first usable id. Ids that are all missing or too long are replaced by a
 * hash of the first one, or of `seed`, so a re-import finds the same one.
 */
export function stableId(ids: unknown[], seed: string): string {
	const given = ids.map(cleanId).filter(Boolean);
	const usable = given.find((id) => id.length <= MAX_ID);
	if (usable) return usable;
	const hash = createHash("sha256").update(given[0] ?? seed);
	return `sha256:${hash.digest("hex").slice(0, 32)}`;
}

/** An ISO string, epoch seconds or milliseconds, or MongoDB's `$date`. */
export function isoTime(value: unknown): string | undefined {
	// Unwrapped once each: a file can nest these until the stack overflows.
	let time = (value as { $date?: unknown } | null)?.$date ?? value;
	const long = (time as { $numberLong?: unknown } | null)?.$numberLong;
	if (typeof long === "string" || typeof long === "number") time = Number(long);
	const ms =
		typeof time === "number"
			? time > 1e11
				? time
				: time * 1000
			: typeof time === "string"
				? Date.parse(time)
				: Number.NaN;
	const date = new Date(ms);
	const year = date.getUTCFullYear();
	return year >= 0 && year <= 9999 ? date.toISOString() : undefined;
}

/**
 * Exact copies collapse into one and are counted by `repeats`. A part that only
 * shares another's id keeps its words under an id made from them.
 */
export function uniqueParts(parts: ImportedPart[]) {
	const kept = new Map<string, ImportedPart>();
	const same = (a: ImportedPart, b: ImportedPart) =>
		a.role === b.role && a.text === b.text;
	for (const part of parts) {
		const holder = kept.get(part.externalId);
		if (!holder) kept.set(part.externalId, part);
		else if (!same(holder, part)) {
			const { externalId, role, text } = part;
			const id = stableId([], JSON.stringify([externalId, role, text]));
			if (!kept.has(id)) kept.set(id, { ...part, externalId: id });
		}
	}
	return { parts: [...kept.values()], repeats: parts.length - kept.size };
}

export const failed = (reason: string, externalId?: unknown): SourceEvent => ({
	type: "failed",
	reason,
	...(typeof externalId === "string" && {
		externalId: cut(externalId, LIMITS.externalId),
	}),
});

/** A type name is a short token. Anything else may be content, so is not echoed. */
export const unknown = (what: string): SourceEvent => ({
	type: "unknown",
	what: /^[\w.:-]{1,60}$/.test(what) ? what : "other",
});

/** Cuts text too long for one part, so that none of it is lost. */
export function splitPart(part: ImportedPart): ImportedPart[] {
	const pieces: ImportedPart[] = [];
	let rest = part.text;
	do {
		let end = Math.min(rest.length, LIMITS.partText);
		// Not between the two halves of one character.
		if (end < rest.length && /[\ud800-\udbff]/.test(rest.charAt(end - 1)))
			end--;
		pieces.push({
			...part,
			externalId: pieces.length
				? `${part.externalId}:${pieces.length}`
				: part.externalId,
			text: rest.slice(0, end),
		});
		rest = rest.slice(end);
	} while (rest);
	return pieces;
}

/** Splits each long part, renaming a piece whose id another part has. */
export function splitParts(parts: ImportedPart[]): ImportedPart[] {
	const taken = new Set(parts.map((part) => part.externalId));
	return parts.flatMap((part) =>
		splitPart(part).map((piece, index) => {
			if (!index) return piece;
			let id = piece.externalId;
			for (let n = 0; taken.has(id); n++)
				id = stableId([], `${piece.externalId}:${n}`);
			taken.add(id);
			return { ...piece, externalId: id };
		}),
	);
}

export function recordEvent(
	input: z.input<typeof importedRecord>,
): SourceEvent {
	const result = importedRecord.safeParse(storable(input));
	return result.success
		? { type: "record", record: result.data }
		: failed(reasonOf(result.error), input.externalId);
}

export function noteEvent(input: z.input<typeof importedNote>): SourceEvent {
	const result = importedNote.safeParse(storable(input));
	return result.success
		? { type: "note", note: result.data }
		: failed(reasonOf(result.error), input.externalId);
}
