import {
	type ImportedPart,
	importedNote,
	importedRecord,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import type { z } from "zod";

/** Names fields and rules only: a reason never carries a value from the file. */
export const reasonOf = (error: z.ZodError) =>
	error.issues
		.slice(0, 3)
		.map((issue) => `${issue.path.join(".") || "value"}: ${issue.code}`)
		.join("; ");

export const failed = (reason: string, externalId?: unknown): SourceEvent => ({
	type: "failed",
	reason,
	...(typeof externalId === "string" && {
		externalId: externalId.slice(0, LIMITS.externalId),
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

export function recordEvent(
	input: z.input<typeof importedRecord>,
): SourceEvent {
	const result = importedRecord.safeParse(input);
	return result.success
		? { type: "record", record: result.data }
		: failed(reasonOf(result.error), input.externalId);
}

export function noteEvent(input: z.input<typeof importedNote>): SourceEvent {
	const result = importedNote.safeParse(input);
	return result.success
		? { type: "note", note: result.data }
		: failed(reasonOf(result.error), input.externalId);
}
