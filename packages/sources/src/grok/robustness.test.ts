import { expect, test } from "bun:test";
import type { SourceEvent } from "@scrubjay/core";
import { entry } from "../testing/entries.ts";
import { grok } from "./index.ts";

type Extra = Record<string, unknown>;
const T = 1772960400;
const say = (_id: unknown, message: unknown, extra: Extra = {}) => ({
	response: { _id, sender: "human", create_time: T, message, ...extra },
});
const bot = (_id: string, message: string, extra: Extra = {}) =>
	say(_id, message, { sender: "assistant", ...extra });
const chat = (responses: unknown[], extra: Extra = {}) => ({
	conversation: { id: "c", create_time: "2026-03-08T09:00:00Z", ...extra },
	responses,
});
const parse = (...conversations: unknown[]) => [
	...(grok.parse([
		entry("prod-grok-backend.json", { conversations }),
	]) as Iterable<SourceEvent>),
];
const records = (events: SourceEvent[]) =>
	events.flatMap((e) => (e.type === "record" ? [e.record] : []));
const parts = (events: SourceEvent[]) =>
	records(events).flatMap((r) => r.parts);
const texts = (events: SourceEvent[]) => parts(events).map((p) => p.text);
const ids = (events: SourceEvent[]) => parts(events).map((p) => p.externalId);
const counted = (events: SourceEvent[]) =>
	events.flatMap((e) => (e.type === "unknown" ? [e.what] : []));
const reasons = (events: SourceEvent[]) =>
	events.flatMap((e) => (e.type === "failed" ? [e.reason] : []));

test("a nested time is not followed to the bottom", () => {
	let date: unknown = "2026-03-04T09:00:00Z";
	for (let depth = 0; depth < 1000; depth++) date = { $date: date };
	const events = parse(chat([say("a", "Q", { create_time: date })]));
	expect(parts(events)[0]?.saidAt).toBeUndefined();
});

test("one bad entry costs only itself", () => {
	const events = parse(chat([null, 5, say("a", "Q")]));
	expect(texts(events)).toEqual(["Q"]);
	expect(reasons(events)).toHaveLength(2);
});

test("a chat with no date takes the earliest message time", () => {
	const events = parse(
		chat(
			[
				say("a", "Q", { create_time: null }),
				say("b", "R", { create_time: T + 60 }),
				say("c", "S"),
			],
			{ create_time: null },
		),
	);
	expect(records(events)[0]?.startedAt).toBe("2026-03-08T09:00:00.000Z");
});

test("a message without a time stays after the one before it", () => {
	const events = parse(
		chat([
			say("a", "second", { create_time: T + 5 }),
			say("b", "third", { create_time: null }),
			say("c", "first"),
		]),
	);
	expect(texts(events)).toEqual(["first", "second", "third"]);
});

test("odd or missing ids and titles never cost the chat", () => {
	const long = "x".repeat(400);
	const events = parse(
		chat([say(undefined, "Q"), say(long, "R"), say({ $oid: "o1" }, "S")], {
			id: undefined,
			title: 5,
		}),
	);
	expect(texts(events)).toEqual(["Q", "R", "S"]);
	expect(ids(events)[0]).toStartWith("sha256:");
	expect(ids(events)[1]).toStartWith("sha256:");
	expect(ids(events)[2]).toBe("o1");
	expect(records(events)[0]).toMatchObject({ title: "" });
	expect(records(events)[0]?.externalId).toBe(`chat:${ids(events)[0]}`);
	expect(records(events)[0]?.url).toBeUndefined();
});

test("an id that cannot be put in a link does not stop the list", () => {
	const events = parse(
		chat([say("a", "Q")], { id: "a\ud800" }),
		chat([say("a", "Q")]),
	);
	expect(records(events)).toHaveLength(2);
});

test("one id keeps different words; copies and split pieces stay apart", () => {
	const again = parse(chat([say("a", "Q"), say("a", "R"), say("a", "R")]));
	expect(texts(again)).toEqual(["Q", "R"]);
	expect(reasons(again)).toEqual(["repeated message id"]);
	const split = parse(
		chat([say("m", "x".repeat(1_000_001)), say("m:1", "other")]),
	);
	expect(new Set(ids(split)).size).toBe(3);
});

const render = '<grok:render card_id="1"><argument>2</argument></grok:render>';

test("markup is removed from replies only, keeping the words around it", () => {
	const events = parse(
		chat([
			say("a", `what is ${render}?`),
			bot("b", `    A <grok:render broken. KEPT. ${render} end`),
		]),
	);
	expect(texts(events)).toEqual([
		`what is ${render}?`,
		"    A <grok:render broken. KEPT.  end",
	]);
	expect(counted(events)).toEqual(["skipped:card"]);
});

test("reasoning and other files are counted", () => {
	const events = [
		...(grok.parse([
			entry("prod-grok-backend.json", {
				conversations: [chat([bot("b", "A", { thinking_trace: "hm" })])],
			}),
			entry("prod-mc-auth-mgmt-api.json", {}),
		]) as Iterable<SourceEvent>),
	];
	expect(counted(events)).toEqual([
		"skipped:unread-file:account",
		"skipped:reasoning",
	]);
	expect(JSON.stringify(events)).not.toContain("hm");
});

test("the sender's case does not matter, and blank lines before words go", () => {
	const events = parse(
		chat([
			say("a", "Q", { sender: "HUMAN" }),
			bot("b", `${render}\n\n    indented`),
		]),
	);
	expect(parts(events).map((p) => [p.role, p.text])).toEqual([
		["user", "Q"],
		["assistant", "    indented"],
	]);
});

test("a time of nested objects does not stop the import", () => {
	let time = "1";
	for (let depth = 0; depth < 100_000; depth++) time = `{"0":${time}}`;
	const list = { conversations: [chat([say("a", "Q", { _id: null })])] };
	const data = Buffer.from(
		JSON.stringify(list).replace(`"create_time":${T}`, `"create_time":${time}`),
	);
	const events = [
		...(grok.parse([
			{ ...entry("prod-grok-backend.json", 0), read: () => data },
		]) as Iterable<SourceEvent>),
	];
	expect(texts(events)).toEqual(["Q"]);
});

test("attachments in an odd shape are counted", () => {
	const events = parse(chat([say("a", "Q", { file_attachments: "f1" })]));
	expect(texts(events)).toEqual(["Q"]);
	expect(counted(events)).toEqual(["skipped:unreadable-attachment"]);
});

test("the export's other lists are counted", () => {
	const events = [
		...(grok.parse([
			entry("prod-grok-backend.json", {
				conversations: [],
				projects: [{ name: "private" }],
				tasks: [{}, {}],
				media_posts: [{}],
			}),
		]) as Iterable<SourceEvent>),
	];
	expect(counted(events)).toEqual([
		"skipped:project",
		"skipped:task",
		"skipped:task",
		"skipped:media-post",
	]);
	expect(JSON.stringify(events)).not.toContain("private");
});

test("what Grok made or did is shown or counted", () => {
	const events = parse(
		chat([
			bot("a", "", { generated_image_urls: ["u1", "u2"] }),
			bot("b", "B", {
				agent_thinking_traces: [{}, {}],
				steps: [{ text: "private" }],
				web_search_results: [{}, {}],
			}),
			bot("c", "C", { generated_image_urls: "u" }),
		]),
	);
	expect(texts(events)).toEqual(["[image]\n[image]", "B", "C"]);
	expect(counted(events)).toEqual([
		"skipped:reasoning",
		"skipped:reasoning",
		"skipped:tool-step",
		"skipped:search-result",
		"skipped:search-result",
		"skipped:unreadable-image",
	]);
	expect(JSON.stringify(events)).not.toContain("private");
});

test("every other key of the export is counted", () => {
	const events = [
		...(grok.parse([
			entry("prod-grok-backend.json", {
				conversations: [],
				projects: { p1: {}, p2: {} },
				tasks: [],
				"private key": [{}],
				version: 2,
			}),
		]) as Iterable<SourceEvent>),
	];
	expect(counted(events)).toEqual([
		"skipped:project",
		"skipped:project",
		"skipped:other-data",
		"skipped:other-data",
	]);
	expect(JSON.stringify(events)).not.toContain("private");
});

test.each([
	["answer listed first", [bot("a", "A"), say("q", "Q")], ["Q", "A"]],
	[
		"two pairs at one time",
		[say("q1", "Q1"), bot("a1", "A1"), say("q2", "Q2"), bot("a2", "A2")],
		["Q1", "A1", "Q2", "A2"],
	],
	[
		"two answers listed before their question",
		[bot("a", "A1"), bot("b", "A2"), say("q", "Q")],
		["Q", "A1", "A2"],
	],
	[
		"a second answer listed before the next question",
		[say("q1", "Q1"), bot("a", "A1"), bot("b", "A2"), say("q2", "Q2")],
		["Q1", "A1", "A2", "Q2"],
	],
	[
		"an earlier question, then an answer listed first",
		[say("a", "Q1", { create_time: T - 60 }), bot("b", "A2"), say("c", "Q2")],
		["Q1", "Q2", "A2"],
	],
	[
		"an untimed question inside the tie",
		[bot("a", "A"), say("u", "U", { create_time: null }), say("c", "C")],
		["C", "A", "U"],
	],
	[
		"an answer whose question has no time",
		[bot("a", "A"), say("q", "Q", { create_time: null })],
		["A", "Q"],
	],
])("at a shared time a question comes first: %s", (_, responses, kept) => {
	expect(texts(parse(chat(responses)))).toEqual(kept);
});

test("a chat ends at the later of its date and its newest message", () => {
	const late = chat([say("a", "Q", { create_time: T + 600 })], {
		modify_time: "2026-03-08T09:01:00Z",
	});
	const early = chat([say("a", "Q")], {
		id: "d",
		modify_time: "2026-03-09T09:00:00Z",
	});
	expect(records(parse(late, early)).map((r) => r.endedAt)).toEqual([
		"2026-03-08T09:10:00.000Z",
		"2026-03-09T09:00:00.000Z",
	]);
});

test("a made id depends on the words, the sender and the time only", () => {
	const bare = (message: string, extra: Extra = {}) =>
		say(undefined, message, extra);
	const all = [
		bare("x"),
		bare("y"),
		bare("x", { sender: "assistant" }),
		bare("x", { create_time: T + 1 }),
	];
	expect(new Set(ids(parse(chat(all)))).size).toBe(4);
	const alone = ids(parse(chat([bare("y")])))[0] as string;
	expect(ids(parse(chat(all)))[1]).toBe(alone);
	const reply = bare("x", { sender: "assistant" });
	const lone = ids(parse(chat([reply])))[0] as string;
	expect(ids(parse(chat([bare("x"), reply])))[1]).toBe(lone);
});

test("several attachments are counted in the marker", () => {
	const events = parse(chat([say("a", "Q", { file_attachments: [1, 2] })]));
	expect(texts(events)).toEqual(["Q\n[2 attachments]"]);
});

test("a chat with no time at all fails by name", () => {
	const events = parse(
		chat([say("a", "Q", { create_time: null })], { create_time: null }),
	);
	expect(reasons(events)).toContain("conversation has no time");
});

const NO_TEXT = "most messages have no text: the export's format may differ";
const NO_TIME = "no message has a time: the export's format may differ";
test.each([
	["text is renamed", [say("a", "", { body: "Q" }), say("b", "")], [NO_TEXT]],
	["times are renamed", [say("a", "Q", { create_time: null })], [NO_TIME]],
	["half have text", [say("a", "Q"), say("b", "")], []],
	["one has a time", [say("a", "Q"), say("b", "R", { create_time: null })], []],
])("a file whose %s says so", (_, responses, expected) => {
	expect(reasons(parse(chat(responses)))).toEqual(expected);
});

test("empty fields are not counted", () => {
	const events = parse(
		chat([bot("a", "A", { steps: "", agent_thinking_traces: [] })]),
	);
	expect(counted(events)).toEqual([]);
});

test("very many tied answers are ordered quickly", () => {
	const answers = Array.from({ length: 50_000 }, (_, n) => bot(`a${n}`, "A"));
	const start = performance.now();
	parse(chat(answers));
	expect(performance.now() - start).toBeLessThan(3000);
}, 60_000);

test("a file that is not an object is reported, not thrown", () => {
	const events = [
		...(grok.parse([
			entry("prod-grok-backend.json", JSON.stringify("x".repeat(1_000_000))),
		]) as Iterable<SourceEvent>),
	];
	expect(reasons(events)).toEqual(["not a list of conversations"]);
	expect(counted(events)).toEqual([]);
});
