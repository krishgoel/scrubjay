import {
	type FileSource,
	importedNote,
	importedRecord,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import type { z } from "zod";
import { cut, skipped, split, storable } from "../coding.ts";
import { redact } from "../redact.ts";
import { parseJson } from "../zip.ts";
import { meta, segment, transcript } from "./schema.ts";

/** One recording folder, read by the app. */
export interface PocketRecording {
	/** The folder's name, which is the local time recording began. */
	folder: string;
	transcript: string;
	meta?: string;
	notes?: { text: string; modifiedAt: string };
}

/** `YYYYMMDDHHMMSS`, or `PHYYMMDDHHMMSS` for one copied off the device. */
function startOf(folder: string): Date | undefined {
	const full = folder.replace(/^PH/, "20");
	const match = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(full);
	if (!match) return;
	const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
		.slice(1)
		.map(Number);
	// `Date` rolls an impossible part over instead of failing. Days and months
	// are checked in UTC, where no clock change can move an hour.
	const day0 = new Date(Date.UTC(year, month - 1, day));
	if (day0.getUTCMonth() !== month - 1 || day0.getUTCDate() !== day) return;
	if (hour > 23 || minute > 59 || second > 59) return;
	return new Date(year, month - 1, day, hour, minute, second);
}

function json<T>(schema: z.ZodType<T>, text: string): T | undefined {
	try {
		return schema.safeParse(parseJson(Buffer.from(text))).data;
	} catch {
		return undefined;
	}
}

function* parse(input: PocketRecording): Iterable<SourceEvent> {
	const { folder: externalId } = input;
	const fail = (reason: string): SourceEvent => ({
		type: "failed",
		// An unrecognised folder name could be anything, so it is not echoed.
		...(startOf(externalId) && { externalId }),
		reason,
	});
	const start = startOf(externalId);
	if (!start) return yield fail("The folder is not named for a time.");
	const body = json(transcript, input.transcript);
	if (!body) return yield fail("transcript.json could not be read.");
	const details = input.meta === undefined ? {} : json(meta, input.meta);
	if (!details) yield fail("meta.json could not be read.");

	const at = (ms: number) => new Date(start.getTime() + ms).toISOString();
	const spoken = [];
	for (const [index, raw] of body.segments.entries()) {
		const read = segment.safeParse(raw);
		if (!read.success) yield fail(`Segment ${index + 1} could not be read.`);
		else if (!read.data.text.trim()) yield skipped("blank-segment");
		// Named by position in the file, which leaving one out does not move.
		else spoken.push({ ...read.data, index });
	}
	const parts = spoken
		.sort((a, b) => a.startMs - b.startMs)
		.flatMap(({ index, speaker, startMs, text }) =>
			split(redact(storable(text))).map((piece, page) => ({
				externalId: page ? `${index}#${page + 1}` : String(index),
				role: "speaker" as const,
				speaker: cut(redact(storable(speaker)), LIMITS.speaker),
				saidAt: at(startMs),
				text: piece,
			})),
		);
	const title = cut(
		redact(storable(details?.name || `Recording ${externalId}`)),
		LIMITS.title,
	);
	const record = importedRecord.safeParse({
		externalId,
		kind: "meeting",
		origin: "meeting",
		title,
		participants: [...new Set(parts.map((part) => part.speaker))]
			.filter(Boolean)
			.slice(0, LIMITS.participants),
		startedAt: start.toISOString(),
		...(body.durationMs !== undefined && { endedAt: at(body.durationMs) }),
		parts,
	});
	if (!record.success)
		return yield fail("The recording does not fit a record.");
	yield { type: "record", record: record.data };
	if (input.notes) yield* notes(externalId, title, input.notes, fail);
}

const NOTE_BODY = 20_000;

/** Long notes become several, never cutting a surrogate pair. */
function* notes(
	recording: string,
	title: string,
	{ text, modifiedAt }: NonNullable<PocketRecording["notes"]>,
	fail: (reason: string) => SourceEvent,
): Iterable<SourceEvent> {
	if (!text.trim()) return yield skipped("empty-notes");
	const whole = redact(storable(text));
	for (let start = 0, page = 1; start < whole.length; page += 1) {
		const body = cut(whole.slice(start), NOTE_BODY);
		const suffix = page > 1 ? `:${page}` : "";
		const note = importedNote.safeParse({
			externalId: `${recording}:notes${suffix}`,
			kind: "note",
			title: cut(`Notes: ${title}`, 300),
			body,
			recordExternalId: recording,
			writtenAt: modifiedAt,
		});
		yield note.success
			? { type: "note", note: note.data }
			: fail("notes.md does not fit a note.");
		start += body.length;
	}
}

export const pocket = {
	kind: "pocket",
	detect: (names) => names.includes("transcript.json"),
	parse,
} satisfies FileSource<PocketRecording>;
