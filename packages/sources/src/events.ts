import {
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
