import { expect, test } from "bun:test";
import type { ImportedRecord, SourceEvent } from "@scrubjay/core";
import fixture from "./fixtures/v1.json";
import { littlebird, matchChats } from "./index.ts";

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
			threads: rows(tables.threads),
			messages: rows(tables.messages),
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

test("chats keep their origin and only what was said, in order", () => {
	const events = parse();
	const chat = find(events, "t1");
	expect(chat.parts.map((p) => [p.externalId, p.role, p.text])).toEqual([
		["a1", "user", "How long does compost take?"],
		["a2", "assistant", "About six months."],
	]);
	expect(find(events, "t2").origin).toBe("routine");
	expect(records(events).map((r) => r.externalId)).not.toContain("t3");
	expect(JSON.stringify(events)).not.toContain("private");
});

test("a question comes before its answer, and microseconds decide ties", () => {
	const at = "2026-03-04T09:00:00.000Z";
	const row = (id: string, role: string, createdAtMicros?: number) => ({
		id,
		threadId: "t1",
		role,
		content: id,
		createdAt: at,
		...(createdAtMicros && { createdAtMicros }),
	});
	const order = (messages: object[]) =>
		find(parse({ messages }), "t1").parts.map((part) => part.externalId);
	expect(order([row("answer", "assistant"), row("ask", "user")])).toEqual([
		"ask",
		"answer",
	]);
	const start = Date.parse(at) * 1000;
	expect(
		order([row("second", "user", start + 2), row("first", "user", start + 1)]),
	).toEqual(["first", "second"]);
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
		threads: [
			{ id: "bad", title: "secret words", createdAt: "secret words" },
			...fixture.threads,
		],
		messages: [
			{ ...fixture.messages[0], id: "x", role: "secret words" },
			{ ...fixture.messages[0], id: "y", role: "narrator" },
			...fixture.messages,
		],
	});
	const failures = events.filter((event) => event.type === "failed");
	expect(failures.map((event) => event.externalId)).toEqual(["bad"]);
	expect(events.filter((event) => event.type === "unknown")).toEqual([
		{ type: "unknown", what: "other" },
		{ type: "unknown", what: "role:narrator" },
	]);
	expect(JSON.stringify(failures)).not.toContain("secret");
	expect(records(events).map((r) => r.externalId)).toEqual([
		"m1",
		"m2",
		"t1",
		"t2",
	]);
});

test("a row that is not JSON fails alone", () => {
	const events = [
		...(littlebird.parse({
			projects: [],
			meetings: [],
			threads: [],
			messages: [],
			journals: [{ data: "{secret" }, ...rows(fixture.journals)],
		}) as Iterable<SourceEvent>),
	];
	expect(events.map((event) => event.type)).toEqual(["failed", "note"]);
	expect(JSON.stringify(events[0])).not.toContain("secret");
});

test("the same chat from ChatGPT is recognised", () => {
	const ours = find(parse(), "t1");
	const theirs = (externalId: string, text: string, saidAt: string) => ({
		...ours,
		externalId,
		parts: [{ externalId: "1", role: "user" as const, text, saidAt }],
	});
	const same = "How long does compost take?";
	expect(
		matchChats(
			[ours],
			[
				theirs("later", same, "2026-03-09T09:00:00Z"),
				theirs("other", "Something else", "2026-03-04T09:00:00Z"),
				theirs("match", `${same}\n`, "2026-03-04T09:00:00.400Z"),
			],
		),
	).toEqual(new Map([["t1", "match"]]));
});
