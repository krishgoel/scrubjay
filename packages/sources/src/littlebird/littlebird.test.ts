import { expect, test } from "bun:test";
import type { ImportedRecord, SourceEvent } from "@scrubjay/core";
import fixture from "./fixtures/v1.json";
import { littlebird } from "./index.ts";

type Tables = Record<keyof typeof fixture, object[]>;
const rows = (list: object[]) =>
	list.map((row) => ({ data: JSON.stringify(row) }));
const parse = (change: Partial<Tables> = {}) => {
	const tables: Tables = { ...fixture, ...change };
	return [
		...(littlebird.parse({
			projects: rows(tables.projects),
			meetings: rows(tables.meetings),
			journals: rows(tables.journals),
		}) as Iterable<SourceEvent>),
	];
};
const records = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "record" ? [event.record] : []));
const notes = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "note" ? [event.note] : []));
const find = (events: SourceEvent[], id: string) =>
	records(events).find((record) => record.externalId === id) as ImportedRecord;

test("a meeting keeps each turn, its people and its project", () => {
	const meeting = find(parse(), "m1");
	expect(meeting.parts.map((p) => [p.externalId, p.speaker, p.text])).toEqual([
		["m1:0", "Ada Fern", "Shall we order beans?"],
		["m1:1", "Speaker 1", "Yes, the climbing ones.\nAnd some peas."],
	]);
	expect(meeting.participants).toEqual(["Ada Fern", "bo@example.com"]);
	expect(meeting.startedAt).toBe("2026-03-01T09:00:00.000Z");
	expect(meeting.projectHint).toEqual({ externalId: "p1", name: "Allotment" });
});

test("summaries, meeting notes and journals become notes", () => {
	expect(
		notes(parse()).map((n) => [n.kind, n.title, n.recordExternalId, n.body]),
	).toEqual([
		["summary", "Seed order", "m1", "### Order\n* Climbing beans"],
		[
			"note",
			"Seed order",
			"m1",
			"## To buy\n- canes (https://example.com/canes)",
		],
		["note", "2026-03-03", undefined, "Planted the first row."],
	]);
});

test("a deleted project is not named, and empty formatting is no note", () => {
	const [meeting] = fixture.meetings;
	const events = parse({
		projects: [{ ...fixture.projects[0], deletedAt: "2026-03-09T00:00:00Z" }],
		meetings: [
			{
				...meeting,
				notes: {
					type: "doc",
					content: [
						{ type: "heading" },
						{ type: "bulletList", content: [{ type: "listItem" }] },
					],
				},
			},
		],
	});
	expect(find(events, "m1").projectHint).toEqual({ externalId: "p1" });
	expect(notes(events).map((n) => n.externalId)).toEqual(["m1:summary", "j1"]);
});

test("deleted rows and blank journals are counted, not silently dropped", () => {
	const gone = { deletedAt: "2026-03-09T00:00:00Z" };
	const [meeting] = fixture.meetings;
	const [journal] = fixture.journals;
	const events = parse({
		projects: [{ ...fixture.projects[0], ...gone }],
		meetings: [{ ...meeting, ...gone }],
		journals: [
			{ ...journal, ...gone },
			{ ...journal, id: "blank", text: " " },
		],
	});
	expect(
		events.map((event) => (event.type === "unknown" ? event.what : event)),
	).toEqual([
		"skipped:deleted-project",
		"skipped:deleted-meeting",
		"skipped:deleted-journal",
		"skipped:journal-without-text",
	]);
});

test("odd line breaks keep the speaker, and a huge turn is split, not lost", () => {
	const [meeting] = fixture.meetings;
	const long = "x".repeat(1_000_000);
	const events = parse({
		meetings: [
			{
				...meeting,
				personifiedTranscript: `[Ada]: one\r\n[Bo]: two\u2028more\r\n[Cy]: ${long}tail`,
			},
		],
	});
	expect(
		find(events, "m1").parts.map((p) => [
			p.externalId,
			p.speaker,
			p.text.length > 20 ? p.text.length : p.text,
		]),
	).toEqual([
		["m1:0", "Ada", "one"],
		["m1:1", "Bo", "two\u2028more"],
		["m1:2", "Cy", 1_000_000],
		["m1:2:1", "Cy", "tail"],
	]);
});

test("text added at the end leaves earlier ids alone", () => {
	const [meeting, ...others] = fixture.meetings;
	const longer = {
		...meeting,
		personifiedTranscript: `${meeting?.personifiedTranscript}\n[Ada Fern]: Good.`,
	};
	const ids = (events: SourceEvent[]) =>
		find(events, "m1").parts.map((part) => part.externalId);
	expect(ids(parse({ meetings: [longer, ...others] }))).toEqual([
		...ids(parse()),
		"m1:2",
	]);
});

test("a bad row fails without quoting it, and the rest carries on", () => {
	const events = parse({
		meetings: [
			{ id: "bad", name: "secret words", createdAt: "secret words" },
			...fixture.meetings,
		],
	});
	const failures = events.filter((event) => event.type === "failed");
	expect(failures.map((event) => event.externalId)).toEqual(["bad"]);
	expect(JSON.stringify(failures)).not.toContain("secret");
	expect(records(events).map((r) => r.externalId)).toEqual(["m1", "m2"]);
});

test("a row that is not JSON fails alone", () => {
	const events = [
		...(littlebird.parse({
			projects: [],
			meetings: [],
			journals: [{ data: "{secret" }, ...rows(fixture.journals)],
		}) as Iterable<SourceEvent>),
	];
	expect(events.map((event) => event.type)).toEqual(["failed", "note"]);
	expect(JSON.stringify(events[0])).not.toContain("secret");
});
