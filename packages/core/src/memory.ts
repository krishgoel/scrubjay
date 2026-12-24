import { z } from "zod";
import { memoryId, partId, projectId, recordId, runId } from "./ids.ts";
import { timestamp } from "./records.ts";

export const memoryKind = z.enum([
	"preference",
	"fact",
	"decision",
	"instruction",
]);
export const memoryBasis = z.enum([
	"entered",
	"stated",
	"observed",
	"inferred",
]);
export const memoryStatus = z.enum([
	"active",
	"proposed",
	"replaced",
	"withdrawn",
]);
export const statement = z.string().min(1).max(300);
export const about = z.string().max(100);
export const appliesWhen = z.string().max(200);
export const reason = z.string().max(500);
/** 'owner', 'routine', or an AI client's id or label. */
export const writtenBy = z.string().max(200);
export const version = z.int().min(1);

const quote = z
	.string()
	.trim()
	.min(8)
	.max(1000)
	.describe("Exact words from the part");

export const evidenceInput = z.strictObject({
	record_id: recordId,
	part_id: partId,
	quote,
});

const evidenceMeta = { version, reported_at: timestamp };

/** Either a quote from a record, or something said in a live chat. */
export const evidence = z.union([
	z.strictObject({
		...evidenceInput.shape,
		...evidenceMeta,
		reported_by: writtenBy.nullable(),
	}),
	z.strictObject({
		record_id: z.null(),
		part_id: z.null(),
		quote: z.null(),
		...evidenceMeta,
		reported_by: writtenBy,
	}),
]);

const fields = {
	id: memoryId,
	kind: memoryKind,
	statement,
	about: about.nullable(),
	project_id: projectId.nullable(),
	applies_when: appliesWhen.nullable(),
	basis: memoryBasis,
	status: memoryStatus,
	valid_from: z.iso.date().nullable(),
	version,
	written_by: writtenBy,
};

export const memory = z.strictObject({
	...fields,
	created_at: timestamp,
	updated_at: timestamp,
});

export const memoryVersion = z.strictObject({
	...fields,
	reason: reason.nullable(),
	run_id: runId.nullable(),
	created_at: timestamp,
});

export type MemoryKind = z.infer<typeof memoryKind>;
export type MemoryBasis = z.infer<typeof memoryBasis>;
export type MemoryStatus = z.infer<typeof memoryStatus>;
export type EvidenceInput = z.infer<typeof evidenceInput>;
export type Evidence = z.infer<typeof evidence>;
export type Memory = z.infer<typeof memory>;
export type MemoryVersion = z.infer<typeof memoryVersion>;
