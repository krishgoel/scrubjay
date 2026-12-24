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
