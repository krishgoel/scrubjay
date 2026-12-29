import { z } from "zod";
import { partId, projectId, recordId } from "./ids.ts";

export const LIMITS = {
	externalId: 300,
	title: 500,
	speaker: 200,
	partText: 1_000_000,
	participants: 200,
	projectName: 200,
	folders: 50,
	folder: 1000,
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
export const SOURCE_NAMES: Record<z.infer<typeof sourceKind>, string> = {
	littlebird: "Littlebird",
	chatgpt: "ChatGPT",
	claude: "Claude",
	grok: "Grok",
	claude_code: "Claude Code",
	codex: "Codex",
	pocket: "Pocket",
	wispr: "Wispr Flow",
};
export const recordKind = z.enum(["meeting", "conversation"]);
export const origin = z.enum(["main", "routine", "meeting"]);
/**
 * A line of its own in the daily routine's prompt. A session that has it and
 * fetches the routine's work is `routine`, so the routine never reads its own
 * chats. Changing it un-marks older sessions.
 */
export const ROUTINE_MARKER = "[scrubjay:routine]";
export const partRole = z.enum(["user", "assistant", "speaker"]);
export const timestamp = z.iso.datetime({ offset: true });
/** Links are opened on click, so no `javascript:` or `file:`. */
export const httpUrl = z.url({ protocol: /^https?$/ });
export const pageCursor = z.string().max(500);
const folder = z.string().max(LIMITS.folder);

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
	url: httpUrl.optional(),
	participants: participants.default([]),
	startedAt: timestamp,
	endedAt: timestamp.optional(),
	projectHint: z
		.strictObject({
			externalId: externalId.optional(),
			name: z.string().max(LIMITS.projectName).optional(),
			folder: folder.optional(),
		})
		.optional(),
	parts: z.array(importedPart),
});

export const project = z.strictObject({
	id: projectId,
	name: z.string().min(1).max(LIMITS.projectName),
	folders: z.array(folder).max(LIMITS.folders),
});

export const record = z.strictObject({
	id: recordId,
	source: sourceKind,
	kind: recordKind,
	origin,
	title: z.string().max(LIMITS.title),
	project_id: projectId.nullable(),
	url: httpUrl.nullable(),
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
