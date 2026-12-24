import { expect, test } from "bun:test";
import { type PocketRecording, pocket } from "./index.ts";

const transcript = await Bun.file(
	`${import.meta.dir}/fixtures/transcript.json`,
).text();
const all = (input: Partial<PocketRecording>) => [
	...pocket.parse({ folder: "20260302093000", transcript, ...input }),
];
/** Without the counts of what was skipped. */
const parse = (input: Partial<PocketRecording>) =>
	all(input).filter((event) => event.type !== "unknown");

// The folder names a local time, so expectations are built the same way.
const local = (second: number) =>
	new Date(2026, 2, 2, 9, 30, second).toISOString();

test("a recording becomes a meeting, and its notes are linked to it", () => {
	const events = parse({
		meta: '{"name":"Kettle review"}',
		notes: { text: "Buy a new lid.", modifiedAt: "2026-03-02T12:00:00Z" },
	});
	expect(events).toMatchObject([
		{
			type: "record",
			record: {
				externalId: "20260302093000",
				kind: "meeting",
				origin: "meeting",
				title: "Kettle review",
				participants: ["Speaker 1", "Speaker 2"],
				// The folder, not `createdAt`, which moves on re-transcription.
				startedAt: local(0),
				endedAt: local(65),
				parts: [
					{ externalId: "0", speaker: "Speaker 1", role: "speaker" },
					{ externalId: "2", saidAt: local(61) },
				],
			},
		},
		{
			type: "note",
			note: {
				externalId: "20260302093000:notes",
				kind: "note",
				title: "Notes: Kettle review",
				body: "Buy a new lid.",
				recordExternalId: "20260302093000",
				writtenAt: "2026-03-02T12:00:00Z",
			},
		},
	]);
});

test("a blank segment and empty notes are counted", () => {
	const notes = { text: " \n", modifiedAt: "2026-03-02T12:00:00Z" };
	expect(all({ notes }).filter((e) => e.type === "unknown")).toEqual([
		{ type: "unknown", what: "skipped:blank-segment" },
		{ type: "unknown", what: "skipped:empty-notes" },
	]);
});

test("a folder from the device carries a two-digit year", () => {
	expect(parse({ folder: "PH260302093000" })).toMatchObject([
		{ record: { startedAt: local(0) } },
	]);
});

test("notes over the body limit are split, not lost", () => {
	const text = "y".repeat(45_000);
	const bodies = parse({
		notes: { text, modifiedAt: "2026-03-02T12:00:00Z" },
	}).flatMap((e) => (e.type === "note" ? [e.note.body] : []));
	expect(bodies.join("")).toBe(text);
});

test.each([
	["a bad folder name", { folder: "SECRETWORD" }],
	["an impossible date", { folder: "20261340093000" }],
	["an impossible hour", { folder: "20260302253000" }],
	["an impossible minute", { folder: "20260302096100" }],
	["an impossible second", { folder: "20260302093075" }],
	["broken JSON", { transcript: "SECRETWORD{" }],
	["the wrong shape", { transcript: '{"segments":"SECRETWORD"}' }],
])("%s fails without content", (_name, input) => {
	const events = parse(input);
	expect(events.map((e) => e.type)).toEqual(["failed"]);
	expect(JSON.stringify(events)).not.toContain("SECRETWORD");
});

test("broken meta.json costs the name, not the recording", () => {
	const events = parse({ meta: "SECRETWORD{" });
	expect(events.map((e) => e.type)).toEqual(["failed", "record"]);
	expect(JSON.stringify(events[0])).not.toContain("SECRETWORD");
});

test("one bad or oversized segment does not cost the recording", () => {
	const segment = (startMs: unknown, text: string) => ({
		startMs,
		speaker: "Speaker 1",
		text,
	});
	const long = "z".repeat(1_200_000);
	const events = all({
		transcript: JSON.stringify({
			durationMs: "?",
			segments: [
				segment(5000, "later"),
				segment("?", "bad"),
				segment(1000, long),
				segment(2000, " "),
			],
		}),
	});
	expect(events.map((e) => (e.type === "unknown" ? e.what : e.type))).toEqual([
		"failed",
		"skipped:blank-segment",
		"record",
	]);
	const parts = events.flatMap((e) =>
		e.type === "record" ? e.record.parts : [],
	);
	expect(parts.map((p) => p.externalId)).toEqual(["2", "2#2", "0"]);
	expect(parts.map((p) => p.text).join("")).toBe(`${long}later`);
});

test("an absurd offset fails that segment without content", () => {
	const events = parse({
		transcript:
			'{"durationMs":1,"segments":[{"startMs":1e300,"speaker":"SECRETWORD","text":"SECRETWORD"}]}',
	});
	expect(events.map((e) => e.type)).toEqual(["failed", "record"]);
	expect(JSON.stringify(events)).not.toContain("SECRETWORD");
});

test("secrets leave neither in speech, names nor notes", () => {
	const secret = `ghp_${"Ab3".repeat(12)}`;
	const events = parse({
		transcript: JSON.stringify({
			durationMs: 1000,
			segments: [{ startMs: 0, speaker: secret, text: `say ${secret}` }],
		}),
		meta: JSON.stringify({ name: secret }),
		notes: { text: secret, modifiedAt: "2026-03-02T12:00:00Z" },
	});
	expect(events.map((e) => e.type)).toEqual(["record", "note"]);
	expect(JSON.stringify(events)).not.toContain(secret);
});

test("a note that cannot be saved is reported", () => {
	const events = parse({ notes: { text: "n", modifiedAt: "bad" } });
	expect(events.map((e) => e.type)).toEqual(["record", "failed"]);
});

test("each page of long notes has its own id", () => {
	const events = parse({
		notes: { text: "y".repeat(45_000), modifiedAt: "2026-03-02T12:00:00Z" },
	});
	expect(
		events.flatMap((e) => (e.type === "note" ? [e.note.externalId] : [])),
	).toEqual([
		"20260302093000:notes",
		"20260302093000:notes:2",
		"20260302093000:notes:3",
	]);
});
