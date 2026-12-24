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

const at = "2026-03-04T09:00:00.000Z";
const said = (id: string, role: string, content = id, extra: object = {}) => ({
	id,
	threadId: "t1",
	role,
	content,
	createdAt: at,
	...extra,
});
const chatParts = (events: SourceEvent[], id = "t1") =>
	find(events, id).parts.map((part) => [part.externalId, part.text]);
const counted = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "unknown" ? [event.what] : []));

test("orders by time, then the remainder, with a question before its answer", () => {
	const order = (messages: object[]) =>
		find(parse({ messages }), "t1").parts.map((part) => part.externalId);
	expect(order([said("answer", "assistant"), said("ask", "user")])).toEqual([
		"ask",
		"answer",
	]);
	// `createdAtMicros` is only what is left below the millisecond.
	const later = "2026-03-04T09:00:00.001Z";
	expect(
		order([
			said("third", "user", "3", { createdAt: later, createdAtMicros: 1 }),
			said("second", "user", "2", { createdAtMicros: 999 }),
			said("first", "user", "1", { createdAtMicros: 2 }),
		]),
	).toEqual(["first", "second", "third"]);
});

const think = "<lb_think>\nsecret\n</lb_think>";
const system = "<system>secret</system>";
const block = "<system>\nsecret\n</system>";
const preamble = "<routine-preamble>secret</routine-preamble>";

// `null` means the words are kept exactly as they are.
test.each([
	["assistant", "t1", `${think}Yes.${think}`, "Yes."],
	["assistant", "t1", `Yes.${think}`, "Yes."],
	["assistant", "t1", `<lb_think>open ${think}Yes.`, null],
	["assistant", "t1", `Type <lb_think>x</lb_think> here.`, null],
	[
		"assistant",
		"t1",
		`${think}Use \`${think}\` tags.`,
		`Use \`${think}\` tags.`,
	],
	["assistant", "t1", `\`\`\`\n${think}\n\`\`\``, null],
	["user", "t1", `${system}${system}`, ""],
	["user", "t1", `<lb_msg_channel_system>secret</lb_msg_channel_system>`, ""],
	["user", "t1", `<system>never closed<system>x</system>`, null],
	["user", "t1", `${system} is a tag I typed`, null],
	["user", "t1", `what is\n${system}`, null],
	[
		"user",
		"t2",
		`${preamble}\n\nCheck the beans.\n\n${block}`,
		"Check the beans.",
	],
	["user", "t2", `${preamble}\n\nCheck.\n${block}`, `Check.\n${block}`],
	["user", "t2", `How do I write this?\n<system>my example</system>`, null],
	["user", "t2", `How do I write this?\n\n<system>my example</system>`, null],
	["user", "t2", `Check <system>x</system>`, null],
	["user", "t2", `<routine-preamble> never closed`, null],
])("hidden text: %s in %s, %j", (role, threadId, content, expected) => {
	const events = parse({
		messages: [said("m", role, content, { threadId })],
	});
	if (expected === "") {
		expect(counted(events)).toContain("skipped:message-hidden-only");
		expect(records(events).map((r) => r.externalId)).not.toContain(threadId);
		return;
	}
	expect(chatParts(events, threadId)).toEqual([["m", expected ?? content]]);
	expect(counted(events).includes("trimmed:hidden-text")).toBe(
		expected !== null,
	);
});

test("very many hidden blocks are stripped quickly", () => {
	const events = parse({
		messages: [
			said("u", "user", `Go.${`\n\n${block}`.repeat(40_000)}`, {
				threadId: "t2",
			}),
			said(
				"a",
				"assistant",
				`${think.repeat(40_000)}Ok.${think.repeat(40_000)}`,
			),
		],
	});
	expect(chatParts(events, "t2")).toEqual([["u", "Go."]]);
	expect(chatParts(events)).toEqual([["a", "Ok."]]);
}, 2000);

test("a blank message is counted, and a character is never cut in half", () => {
	const events = parse({
		messages: [
			said("blank", "user", " \n "),
			said("big", "user", `${"x".repeat(999_999)}\u{1F600}y`),
		],
	});
	expect(chatParts(events).map(([id, text]) => [id, text?.length])).toEqual([
		["big", 999_999],
		["big:1", 3],
	]);
	expect(counted(events)).toContain("skipped:message-without-text");
});

test("every row is imported or counted", () => {
	const events = parse({
		threads: [
			...fixture.threads,
			{ ...fixture.threads[0], id: "gone", deletedAt: at },
		],
		messages: [
			said("kept", "user"),
			said("quiet", "assistant", ""),
			said("file", "user", "", { fileIds: ["f"] }),
			said("files", "assistant", "Here.", { fileIds: ["f", "g"] }),
			said("orphan", "user", "x", { threadId: "nowhere" }),
			said("dropped", "user", "x", { threadId: "gone" }),
			said("deleted", "user", "x", { deletedAt: at }),
		],
	});
	expect(chatParts(events)).toEqual([
		["kept", "kept"],
		["file", "[attachment]"],
		["files", "Here.\n[2 attachments]"],
	]);
	expect(counted(events).sort()).toEqual([
		"skipped:deleted-message",
		"skipped:deleted-thread",
		"skipped:message-without-text",
		"skipped:message-without-thread",
		"skipped:message-without-thread",
		"skipped:thread-without-messages",
		"skipped:thread-without-messages",
	]);
});

test("a huge message is split and the chat survives", () => {
	const events = parse({
		messages: [said("big", "user", `${"x".repeat(1_000_000)}tail`)],
	});
	expect(chatParts(events).map(([id, text]) => [id, text?.length])).toEqual([
		["big", 1_000_000],
		["big:1", 4],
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
		threads: [],
		messages: [],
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
	expect(
		counted(events).filter((what) => !what.startsWith("skipped:")),
	).toEqual(["other", "role:narrator"]);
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

type Line = [role: "user" | "assistant", text: string, second?: number];
const chatOf = (externalId: string, lines: Line[]): ImportedRecord => ({
	...find(parse(), "t1"),
	externalId,
	parts: lines.map(([role, text, second = 0], index) => ({
		externalId: `${externalId}-${index}`,
		role,
		text,
		saidAt: `2026-03-04T09:00:0${second}.000Z`,
	})),
});
const hi: Line = ["user", "Hi"];
const reply: Line = ["assistant", "Hello.", 1];
const more: Line = ["user", "And peas?", 5];

test("the chat sharing most messages wins, and later messages are listed", () => {
	const ours = chatOf("ours", [hi, reply, more]);
	const found = matchChats(
		[ours],
		[chatOf("greeting", [hi]), chatOf("theirs", [["user", "Hi \n"], reply])],
	);
	expect(found).toEqual(
		new Map([["ours", { chatgpt: "theirs", missing: ["ours-2"] }]]),
	);
});

test("a tie matches nothing, and a chat is matched only once", () => {
	expect(
		matchChats([chatOf("ours", [hi])], [chatOf("a", [hi]), chatOf("b", [hi])])
			.size,
	).toBe(0);
	expect(
		matchChats(
			[chatOf("short", [hi]), chatOf("long", [hi, reply])],
			[chatOf("theirs", [hi, reply])],
		),
	).toEqual(new Map([["long", { chatgpt: "theirs", missing: [] }]]));
});

test("other words, another time or only an answer is not the same chat", () => {
	const theirs = chatOf("theirs", [["user", "Something else"], reply]);
	const late = chatOf("late", [["user", "Hi", 9]]);
	expect(matchChats([chatOf("ours", [hi, reply])], [theirs, late]).size).toBe(
		0,
	);
});

test("each message is paired once, choosing pairs so that most match", () => {
	const at = (id: string, lines: [string, string][]): ImportedRecord => ({
		...chatOf(id, []),
		parts: lines.map(([part, time]) => ({
			externalId: part,
			role: "user",
			text: "Hi",
			saidAt: `2026-03-04T09:00:${time}Z`,
		})),
	});
	// Taking the later copy first would strand the second message.
	expect(
		matchChats(
			[
				at("ours", [
					["a", "01.000"],
					["b", "02.500"],
				]),
			],
			[
				at("theirs", [
					["x", "01.750"],
					["y", "00.250"],
				]),
			],
		),
	).toEqual(new Map([["ours", { chatgpt: "theirs", missing: [] }]]));
	// Listed late message first, which would take the only copy of the early one.
	expect(
		matchChats(
			[
				at("ours", [
					["p", "01.000"],
					["q", "00.000"],
				]),
			],
			[
				at("theirs", [
					["c", "00.500"],
					["d", "01.500"],
				]),
			],
		),
	).toEqual(new Map([["ours", { chatgpt: "theirs", missing: [] }]]));
	expect(
		matchChats(
			[
				at("ours", [
					["a", "01.000"],
					["b", "01.100"],
				]),
			],
			[at("theirs", [["x", "01.000"]])],
		),
	).toEqual(new Map([["ours", { chatgpt: "theirs", missing: ["b"] }]]));
});

test("the same words from the other side are not the same message", () => {
	const theirs = chatOf("theirs", [
		["assistant", "Hi"],
		["user", "Hello.", 1],
	]);
	expect(matchChats([chatOf("ours", [hi, reply])], [theirs]).size).toBe(0);
});

test("attachment and image markers do not stop a match", () => {
	const ours = chatOf("ours", [["user", "Look.\n[2 attachments]"]]);
	const theirs = chatOf("theirs", [["user", "[image]\nLook."]]);
	expect(matchChats([ours], [theirs])).toEqual(
		new Map([["ours", { chatgpt: "theirs", missing: [] }]]),
	);
});

test("file names and citation markers do not stop a match either", () => {
	const marker = `\ue200entity\ue202["person","Ada"]\ue201`;
	const cite = "\ue200cite\ue202x\ue201";
	const ours = chatOf("ours", [["user", `Ask ${marker} ${cite}`]]);
	const theirs = chatOf("theirs", [["user", "Ask Ada\n[file: a b.pdf]"]]);
	expect(matchChats([ours], [theirs])).toEqual(
		new Map([["ours", { chatgpt: "theirs", missing: [] }]]),
	);
});
