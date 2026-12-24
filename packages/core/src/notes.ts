import { z } from "zod";
import { noteId, projectId, recordId, runId } from "./ids.ts";
import { version, writtenBy } from "./memory.ts";
import { LIMITS, timestamp } from "./records.ts";

export const noteKind = z.enum(["summary", "daily", "note"]);
export const noteTitle = z.string().min(1).max(300);
export const noteBody = z.string().max(20_000);

const externalId = z.string().min(1).max(LIMITS.externalId);

/** A note a parser yields. Daily notes are never imported. */
export const importedNote = z
	.strictObject({
		externalId,
		kind: noteKind.extract(["summary", "note"]),
		title: noteTitle,
		body: noteBody,
		recordExternalId: externalId.optional(),
		writtenAt: timestamp,
	})
	.refine((input) => input.kind !== "summary" || input.recordExternalId, {
		path: ["recordExternalId"],
		error: "A summary needs recordExternalId.",
	});

export const note = z.strictObject({
	id: noteId,
	kind: noteKind,
	title: noteTitle,
	body: noteBody,
	day: z.iso.date().nullable(),
	record_id: recordId.nullable(),
	project_id: projectId.nullable(),
	version,
	written_by: writtenBy,
	created_at: timestamp,
	updated_at: timestamp,
});

export const noteVersion = z.strictObject({
	version,
	title: noteTitle,
	body: noteBody,
	written_by: writtenBy,
	run_id: runId.nullable(),
	created_at: timestamp,
});

export type ImportedNote = z.infer<typeof importedNote>;
export type NoteKind = z.infer<typeof noteKind>;
export type Note = z.infer<typeof note>;
export type NoteVersion = z.infer<typeof noteVersion>;
