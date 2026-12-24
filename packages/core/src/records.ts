import { z } from "zod";
import { partId, projectId, recordId } from "./ids.ts";

export const LIMITS = {
	externalId: 300,
	title: 500,
	speaker: 200,
	partText: 1_000_000,
	participants: 200,
	projectName: 200,
} as const;

export const sourceKind = z.enum([
	"littlebird",
	"chatgpt",
	"claude",
	"grok",
	"claude_code",
	"codex",
	"pocket",
	"wispr",
]);
export const recordKind = z.enum(["meeting", "conversation"]);
export const origin = z.enum(["main", "routine", "meeting"]);
export const partRole = z.enum(["user", "assistant", "speaker"]);
export const timestamp = z.iso.datetime({ offset: true });

const externalId = z.string().min(1).max(LIMITS.externalId);
const participants = z
	.array(z.string().max(LIMITS.speaker))
	.max(LIMITS.participants);

/** One message or utterance. Its position is its index in the record. */
export const importedPart = z.strictObject({
	externalId,
	role: partRole,
	speaker: z.string().max(LIMITS.speaker).optional(),
	saidAt: timestamp.optional(),
	text: z.string().max(LIMITS.partText),
});

/** What a parser yields. The database assigns the ids. */
export const importedRecord = z.strictObject({
	externalId,
	kind: recordKind,
	origin: origin.default("main"),
	title: z.string().max(LIMITS.title),
	url: z.url().optional(),
	participants: participants.default([]),
	startedAt: timestamp,
	endedAt: timestamp.optional(),
	projectHint: z
		.strictObject({
			externalId: externalId.optional(),
			name: z.string().max(LIMITS.projectName).optional(),
			folder: z.string().optional(),
		})
		.optional(),
	parts: z.array(importedPart),
});

export const project = z.strictObject({
	id: projectId,
	name: z.string().min(1).max(LIMITS.projectName),
	folders: z.array(z.string()),
});

export const record = z.strictObject({
	id: recordId,
	source: sourceKind,
	kind: recordKind,
	origin,
	title: z.string().max(LIMITS.title),
	project_id: projectId.nullable(),
	url: z.url().nullable(),
	participants,
	started_at: timestamp,
	ended_at: timestamp.nullable(),
});

export const recordPart = z.strictObject({
	part_id: partId,
	speaker: z
		.string()
		.max(LIMITS.speaker)
		.describe("Name, or user/assistant if unnamed"),
	at: timestamp.nullable(),
	text: z.string().max(LIMITS.partText),
});

export const recordWithParts = record.extend({ parts: z.array(recordPart) });

export type SourceKind = z.infer<typeof sourceKind>;
export type RecordKind = z.infer<typeof recordKind>;
export type Origin = z.infer<typeof origin>;
export type PartRole = z.infer<typeof partRole>;
export type ImportedPart = z.infer<typeof importedPart>;
export type ImportedRecord = z.infer<typeof importedRecord>;
export type Project = z.infer<typeof project>;
export type StoredRecord = z.infer<typeof record>;
export type RecordPart = z.infer<typeof recordPart>;
export type RecordWithParts = z.infer<typeof recordWithParts>;
