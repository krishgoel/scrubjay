import { describe, expect, test } from "bun:test";
import type { SourceEvent } from "@scrubjay/core";
import { claudeNames, exportKind } from "../detect.ts";
import { entry } from "../testing/entries.ts";
import { chatgpt } from "./index.ts";

const T = 1772614800;
type Extra = Record<string, unknown>;
const node = (
	parent: string | null,
	role: string,
	content: Extra,
	extra: Extra = {},
) => ({
	parent,
	message: { author: { role }, create_time: T, content, ...extra },
});
const words = (text: string) => ({ content_type: "text", parts: [text] });
const user = (parent: string | null, text: string, extra: Extra = {}) =>
	node(parent, "user", words(text), extra);
const bot = (parent: string | null, content: Extra | string, extra?: Extra) =>
	node(
		parent,
		"assistant",
		typeof content === "string" ? words(content) : content,
		extra,
	);
const chat = (mapping: object, extra: Extra = {}) => ({
	conversation_id: "c",
	create_time: T,
	mapping,
	current_node: "n",
	...extra,
});
const parse = (...chats: unknown[]) => [
	...(chatgpt.parse([
		entry("conversations.json", chats),
	]) as Iterable<SourceEvent>),
];
const records = (events: SourceEvent[]) =>
	events.flatMap((e) => (e.type === "record" ? [e.record] : []));
const texts = (events: SourceEvent[]) =>
	records(events).flatMap((r) => r.parts.map((p) => p.text));
// These messages carry no id of their own, which is counted and tested apart.
const counted = (events: SourceEvent[]) =>
	events.flatMap((e) =>
		e.type === "unknown" && e.what !== "made-id:from-node" ? [e.what] : [],
	);
const reasons = (events: SourceEvent[]) =>
	events.flatMap((e) => (e.type === "failed" ? [e.reason] : []));

const q = user(null, "Q");
const ok = bot("u", "A");
const file = (name: string) => ({ metadata: { attachments: [{ name }] } });
const canvasCall = (content: Extra) =>
	bot("u", content, { recipient: "canmore.create_textdoc" });
const marked = (text: string) => ({ u: q, n: bot("u", text) });

// name, mapping, texts kept, types counted, chat fields
type Case = [string, object, string[], string[], Extra?];
const cases: Case[] = [
	[
		"another branch",
		{ u: q, old: bot("u", "old"), n: ok },
		["Q", "A"],
		["skipped:other-branch"],
	],
	[
		"a missing current node and an empty orphan",
		{ u: q, n: ok, o: { parent: null } },
		["Q", "A"],
		[],
		{ current_node: undefined },
	],
	[
		"a missing current node takes the latest leaf",
		{
			u: q,
			n: bot("u", "new", { create_time: T + 9 }),
			old: bot("u", "older"),
		},
		["Q", "new"],
		["skipped:other-branch"],
		{ current_node: undefined },
	],
	[
		"a dangling current node",
		{ u: q, n: ok, o: { parent: null } },
		["Q", "A"],
		[],
		{ current_node: "gone" },
	],
	[
		"one unreadable node",
		{ u: q, n: ok, z: null, y: { parent: 5 } },
		["Q", "A"],
		["skipped:unreadable-node"],
	],
	[
		"a node called __proto__",
		JSON.parse(
			`{"__proto__":${JSON.stringify(q)},"n":${JSON.stringify(bot("__proto__", "A"))}}`,
		),
		["Q", "A"],
		[],
	],
	[
		"a nameless upload",
		{ u: user(null, "Q", { metadata: { attachments: [{}] } }), n: ok },
		["Q", "A"],
		["skipped:nameless-file"],
	],
	[
		"a tool message",
		{ u: q, t: node("u", "tool", words("out")), n: bot("t", "A") },
		["Q", "A"],
		["skipped:tool-message"],
	],
	[
		"a tool-made image",
		{
			u: q,
			t: node("u", "tool", {
				content_type: "multimodal_text",
				parts: [{ content_type: "image_asset_pointer" }],
			}),
			n: bot("t", "A"),
		},
		["Q", "A"],
		["skipped:tool-image"],
	],
	[
		"a tool call",
		{
			u: q,
			n: bot("u", { content_type: "code", text: "x" }, { recipient: "python" }),
		},
		["Q"],
		["skipped:tool-call"],
	],
	[
		"a tool call with no recipient",
		{ u: q, n: bot("u", { content_type: "code", text: 'search("x")' }) },
		["Q"],
		["skipped:tool-call"],
	],
	[
		"a canvas with no recipient",
		{
			u: q,
			n: bot("u", {
				content_type: "code",
				text: '{"name":"D","content":"doc"}',
			}),
		},
		["Q", "doc"],
		[],
	],
	[
		"code shown to the user",
		{
			u: q,
			n: bot(
				"u",
				{ content_type: "code", parts: ["x = 1"] },
				{ recipient: "all" },
			),
		},
		["Q", "x = 1"],
		[],
	],
	[
		"reasoning",
		{ u: q, t: bot("u", { content_type: "thoughts" }), n: bot("t", "A") },
		["Q", "A"],
		["skipped:reasoning"],
	],
	[
		"custom instructions",
		{
			u: q,
			t: node("u", "user", { content_type: "user_editable_context" }),
			n: bot("t", "A"),
		},
		["Q", "A"],
		["skipped:custom-instructions"],
	],
	[
		"a hidden message",
		{
			u: q,
			t: user("u", "secret", {
				metadata: { is_visually_hidden_from_conversation: true },
			}),
			n: bot("t", "A"),
		},
		["Q", "A"],
		["skipped:hidden-message"],
	],
	[
		"a voice message without words",
		{
			u: node(null, "user", {
				content_type: "multimodal_text",
				parts: [{ content_type: "audio_asset_pointer" }],
			}),
			n: ok,
		},
		["A"],
		["skipped:voice-without-transcript"],
	],
	[
		"an uploaded file",
		{ u: user(null, "", file("lease.pdf")), n: ok },
		["[file: lease.pdf]", "A"],
		[],
	],
	[
		"text outside parts",
		{ u: q, n: bot("u", { content_type: "text", text: "real" }) },
		["Q", "real"],
		[],
	],
	[
		"a part with no type",
		{
			u: node(null, "user", {
				content_type: "text",
				parts: [{ text: "typed" }],
			}),
			n: ok,
		},
		["typed", "A"],
		[],
	],
	[
		"an unknown part",
		{
			u: node(null, "user", {
				content_type: "text",
				parts: [{ content_type: "hologram" }, "hi"],
			}),
			n: ok,
		},
		["hi", "A"],
		["part:hologram"],
	],
	[
		"the plain form of an interactive reply",
		{
			u: q,
			n: bot("u", "<box/>", {
				metadata: { model_dil_v2: { fallbackMarkdown: "plain" } },
			}),
		},
		["Q", "plain"],
		[],
	],
	[
		"a writing block",
		marked(":::writing\nDear Sam\n:::"),
		["Q", ":::writing\nDear Sam\n:::"],
		[],
	],
	[
		"a canvas sent in parts",
		{
			u: q,
			n: canvasCall({
				content_type: "text",
				parts: ['{"name":"D","content":"whole"}'],
			}),
		},
		["Q", "whole"],
		[],
	],
	[
		"a canvas rewritten",
		{
			u: q,
			t: canvasCall({ content_type: "code", text: '{"content":"draft"}' }),
			n: bot(
				"t",
				{
					content_type: "code",
					text: '{"updates":[{"pattern":".*","replacement":"final"},{"pattern":"a","replacement":"b"}]}',
				},
				{ recipient: "canmore.update_textdoc" },
			),
		},
		["Q", "draft", "final"],
		["skipped:canvas-edit"],
	],
	[
		"an unclosed marker",
		marked("Before \ue200cite broken. KEPT. \ue200cite\ue202turn0\ue201 after"),
		["Q", "Before cite broken. KEPT.  after"],
		[],
	],
	[
		"a link marker",
		marked("See \ue200url\ue202The Guide\ue202https://example.com\ue201 now"),
		["Q", "See The Guide now"],
		[],
	],
	[
		"an entity with quotes",
		marked('Read \ue200entity\ue202["book","The \\"Fern\\" Guide"]\ue201 now'),
		["Q", 'Read The "Fern" Guide now'],
		[],
	],
	[
		"glyphs the user typed",
		{ u: user(null, "a \ue200 b \ue201 c"), n: ok },
		["a \ue200 b \ue201 c", "A"],
		[],
	],
	[
		"odd fields",
		{
			u: user(null, "Q", {
				create_time: {},
				metadata: { is_visually_hidden_from_conversation: "no" },
			}),
			n: ok,
		},
		["Q", "A"],
		[],
		{ title: 5, update_time: {}, create_time: T * 1e6 },
	],
	[
		"a current node on the empty root",
		{ r: { parent: null }, u: user("r", "Q"), n: ok },
		["Q", "A"],
		[],
		{ current_node: "r" },
	],
	[
		"a current node whose path holds only a tool message",
		{
			u: q,
			n: ok,
			s: { parent: null },
			t: node("s", "tool", words("out")),
		},
		["Q", "A"],
		["skipped:other-branch"],
		{ current_node: "t" },
	],
	[
		"an older branch with a time and a newer one without",
		{
			u: q,
			old: bot("u", "old"),
			n: bot("u", "new", { create_time: null }),
		},
		["Q", "new"],
		["skipped:other-branch"],
		{ current_node: undefined },
	],
	[
		"a later tool message on an abandoned branch",
		{
			u: q,
			old: bot("u", "old"),
			t: node("old", "tool", words("out"), { create_time: T + 99 }),
			n: bot("u", "new", { create_time: T + 9 }),
		},
		["Q", "new"],
		["skipped:other-branch", "skipped:other-branch"],
		{ current_node: undefined },
	],
	[
		"a system message",
		{ u: q, s: node("u", "system", words("rules")), n: bot("s", "A") },
		["Q", "A"],
		["role:system"],
	],
	[
		"known tool traffic",
		{
			u: q,
			t: bot("u", { content_type: "tether_quote", text: "quoted" }),
			n: bot("t", "A"),
		},
		["Q", "A"],
		["skipped:tool-message"],
	],
	[
		"a canvas that is not JSON",
		{ u: q, n: canvasCall({ content_type: "code", text: "raw doc {" }) },
		["Q", "raw doc {"],
		[],
	],
	[
		"a message with nothing in it",
		{ u: q, e: bot("u", ""), n: bot("e", "A") },
		["Q", "A"],
		["skipped:message-without-text"],
	],
	[
		"a blank plain form",
		{
			u: q,
			n: bot("u", "real answer", {
				metadata: { model_dil_v2: { fallbackMarkdown: " \n " } },
			}),
		},
		["Q", "real answer"],
		[],
	],
	[
		"a video beside words",
		{
			u: node(null, "user", {
				content_type: "multimodal_text",
				parts: ["see", { content_type: "video_container_asset_pointer" }],
			}),
			n: ok,
		},
		["see", "A"],
		["skipped:asset"],
	],
	[
		"an empty text part",
		{
			u: node(null, "user", {
				content_type: "text",
				parts: [{ content_type: "text", text: "" }, "hi"],
			}),
			n: ok,
		},
		["hi", "A"],
		[],
	],
	[
		"`text` that differs from the parts",
		{
			u: node(null, "user", {
				content_type: "text",
				parts: ["one"],
				text: "two",
			}),
			n: ok,
		},
		["one\ntwo", "A"],
		["text-differs-from-parts"],
	],
	[
		"code the user sent",
		{
			u: node(null, "user", { content_type: "code", text: "x = 1" }),
			n: ok,
		},
		["x = 1", "A"],
		[],
	],
	[
		"an indented first line",
		marked("    indented \ue200cite\ue202a\ue201"),
		["Q", "    indented"],
		[],
	],
	[
		"blank lines left before the words",
		marked("\ue200cite\ue202a\ue201\n\n    x"),
		["Q", "    x"],
		[],
	],
	[
		"an empty chat",
		{ r: { parent: null, message: null } },
		[],
		["skipped:thread-without-messages"],
	],
];

test.each(cases)(
	"keeps and counts: %s",
	(_, mapping, kept, types, extra = {}) => {
		const events = parse(chat(mapping, extra));
		expect(reasons(events)).toEqual([]);
		expect(texts(events)).toEqual(kept);
		expect(counted(events)).toEqual(types);
	},
);

describe("ids and times", () => {
	const ids = (events: SourceEvent[]) =>
		records(events).flatMap((r) => r.parts.map((p) => p.externalId));

	test("empty, overlong and repeated ids are replaced", () => {
		const long = "x".repeat(400);
		const events = parse(
			chat({ u: user(null, "Q", { id: "" }), n: bot("u", "A", { id: long }) }),
		);
		expect(ids(events)).toEqual(["u", "n"]);
		const twice = parse(
			chat({
				u: user(null, "Q", { id: "same" }),
				n: bot("u", "A", { id: "same" }),
			}),
		);
		expect(ids(twice)).toEqual(["same", "n"]);
		const nul = parse(chat({ n: user(null, "Q", { id: "\0" }) }));
		expect(ids(nul)).toEqual(["n"]);
		const unnamed = parse({ ...chat({ n: q }), conversation_id: undefined });
		expect(records(unnamed)[0]?.externalId).toBe("chat:n");
	});

	test("a split piece never takes another message's id", () => {
		const events = parse(
			chat({
				u: user(null, "x".repeat(1_000_001), { id: "m" }),
				n: bot("u", "A", { id: "m:1" }),
			}),
		);
		expect(new Set(ids(events)).size).toBe(3);
		expect(ids(events)[0]).toBe("m");
		expect(ids(events)[2]).toBe("m:1");
	});

	test.each([
		["seconds", T, "09:00"],
		["milliseconds", (T - 60) * 1000, "08:59"],
		["an ISO string", "2026-03-04T09:00:00Z", "09:00"],
	])("reads %s", (_, time, minute) => {
		const events = parse(chat({ n: q }, { create_time: time }));
		expect(records(events)[0]?.startedAt).toBe(`2026-03-04T${minute}:00.000Z`);
	});

	test("a chat with no date takes its messages'; with none it fails", () => {
		const dated = parse(chat({ n: q }, { create_time: T * 1e9 }));
		expect(records(dated)[0]?.startedAt).toBe("2026-03-04T09:00:00.000Z");
		const none = parse(
			chat(
				{ n: user(null, "Q", { create_time: null }) },
				{ create_time: null },
			),
		);
		expect(reasons(none)).toEqual(["conversation has no time"]);
	});

	test("what Postgres refuses is cleaned, without halving a character", () => {
		const events = parse(
			chat(
				{ n: user(null, "a\0b \ud83d c") },
				{ title: `${"x".repeat(499)}🌱` },
			),
		);
		expect(texts(events)).toEqual(["ab \ufffd c"]);
		expect(records(events)[0]?.title).toBe("x".repeat(499));
	});
});

test("`conversation_id` is the id, before `id`", () => {
	const events = parse(chat({ n: q }, { id: "other" }));
	expect(records(events)[0]?.externalId).toBe("c");
});

const q1 = user(null, "Q1");
const a1 = bot("q1", "A1", { create_time: T + 1 });
const q2 = user("a1", "Q2", { create_time: T + 2 });
const a2 = bot("q2", "A2", { create_time: T + 3 });
test.each([
	["a null node", { a2, q1, q2, a1: null }],
	["an absent node", { a2, q1, q2 }],
	["a parent of the wrong type", { a2, q1, a1, q2: { ...q2, parent: 5 } }],
	["no parent message", { a2, q1, q2: { ...q2, parent: "gone" } }],
])("a path broken by %s imports every message, in time order", (_, mapping) => {
	for (const current_node of ["a2", undefined]) {
		const events = parse(chat(mapping, { current_node }));
		const all = "a1" in mapping && mapping.a1 ? ["A1"] : [];
		expect(texts(events)).toEqual(["Q1", ...all, "Q2", "A2"]);
		expect(counted(events)).toContain("broken-branch:all-imported");
		expect(counted(events)).not.toContain("skipped:other-branch");
	}
});

test.each([
	["a stray reply", { s: bot("gone", "stray") }],
	[
		"a chain under a broken tool message",
		{ t: node("gone", "tool", words("out")), s: bot("t", "stray") },
	],
])("without a current node, %s is kept beside the real chat", (_, extra) => {
	const mapping = { u: q, n: bot("u", "A", { create_time: T + 9 }), ...extra };
	const events = parse(chat(mapping, { current_node: undefined }));
	expect(texts(events)).toEqual(["Q", "stray", "A"]);
	expect(counted(events)).toContain("broken-branch:all-imported");
});

test("a message from neither side is reported for what it is", () => {
	const odd = { parent: null, message: { author: {}, content: words("x") } };
	const events = parse(chat({ u: odd }, { current_node: undefined }));
	expect(reasons(events)).toEqual(["message: author.role: invalid_type"]);
});

test("a tool message after the last reply does not lose it", () => {
	const mapping = { u: q, n: ok, t: node("n", "tool", words("out")) };
	const events = parse(chat(mapping, { current_node: undefined }));
	expect(texts(events)).toEqual(["Q", "A"]);
});

test.each([
	[
		"an abandoned answer",
		{
			u: user("gone", "Q"),
			n: bot("u", "A"),
			old: bot("u", "old"),
		},
		["Q", "A"],
	],
	[
		"an edited first prompt",
		{
			q: user("gone", "first"),
			u: user("gone", "edited"),
			n: bot("u", "A"),
		},
		["edited", "A"],
	],
])("a chat missing only its root keeps its branch, with %s", (_, m, kept) => {
	const events = parse(chat(m));
	expect(texts(events)).toEqual(kept);
	expect(counted(events)).toEqual(["skipped:other-branch"]);
});

test("taking everything never puts a message before its parent", () => {
	const events = parse(
		chat({
			a: bot("blank", "A1"),
			blank: { parent: "q", message: null },
			q: user("gone", "Q1", { create_time: T + 9 }),
			n: user("lost", "Z", { create_time: T + 20 }),
		}),
	);
	expect(texts(events)).toEqual(["Q1", "A1", "Z"]);
	expect(counted(events)).toContain("broken-branch:all-imported");
});

test("a very long chain that needs checking is not slow", () => {
	const mapping: Record<string, unknown> = {};
	for (let i = 1; i < 50_000; i++) mapping[`m${i}`] = user(`m${i - 1}`, "x");
	mapping.m0 = user(null, "x");
	const start = performance.now();
	parse(chat(mapping, { current_node: "m49999" }));
	expect(performance.now() - start).toBeLessThan(5000);
}, 60_000);

test("in a broken chat, a message without a time stays after its neighbour", () => {
	const events = parse(
		chat(
			{
				x: user("lost", "later", { create_time: T + 5 }),
				y: bot("missing", "undated", { create_time: null }),
				n: user("gone", "earlier"),
			},
			{ current_node: "n" },
		),
	);
	expect(texts(events)).toEqual(["earlier", "later", "undated"]);
});

test("a loop with no current message is reported, never silent", () => {
	const events = parse(
		chat({ x: user("y", "one"), y: user("x", "two") }, { current_node: null }),
	);
	expect(reasons(events)).toEqual(["conversation has no current message"]);
});

test("reasons never quote the file, and junk does not stop the list", () => {
	const events = parse(
		null,
		5,
		{ mapping: "secret words" },
		chat({ n: { parent: null, message: { author: "secret words" } } }),
		chat({ "secret words": { parent: 5 }, n: q }),
	);
	expect(reasons(events).length).toBeGreaterThan(3);
	expect(JSON.stringify(reasons(events))).not.toContain("secret");
	expect(texts(events)).toEqual(["Q"]);
});

test("gaps, unread files and a missing list are reported", () => {
	const events = [
		...(chatgpt.parse([
			entry("conversations-000.json", []),
			entry("conversations-002.json", {}),
			entry("library_files.json", []),
			entry("user.json", {}),
		]) as Iterable<SourceEvent>),
	];
	expect(reasons(events)).toEqual([
		"a numbered conversations file is missing",
		"not a list of conversations",
	]);
	expect(counted(events)).toEqual([
		"skipped:unread-file:library",
		"skipped:unread-file:account",
	]);
});

const claudeShape = [{ chat_messages: [] }];
test.each([
	["a junk first entry", ["conversations.json"], [{}, 5, { mapping: {} }]],
	[
		"a wrapping object",
		["conversations.json"],
		{ conversations: [{ mapping: {} }] },
	],
	[
		"numbered files beside memories",
		["conversations-000.json", "memories.json"],
		[],
	],
])("a ChatGPT export with %s is recognised", (_, names, list) => {
	expect(exportKind(names.map((name) => entry(name, list)))).toBe("chatgpt");
});
test.each([
	[["conversations.json", "export_manifest.json"], [], "chatgpt"],
	[["conversations.json", "users.json"], [], "claude"],
	[["conversations-000.json"], [], "chatgpt"],
	[["conversations.json"], [{ mapping: {} }], "chatgpt"],
	[["conversations.json"], claudeShape, "claude"],
	[
		["conversations.json", "users.json", "export_manifest.json"],
		claudeShape,
		"claude",
	],
])("%j holding %j is %s, claimed by no more than one", (names, list, kind) => {
	const entries = names.map((name) => entry(name, list));
	expect(exportKind(entries)).toBe(kind as "chatgpt");
	expect(
		[chatgpt.detect(names), claudeNames(names)].filter(Boolean).length,
	).toBeLessThan(2);
});

test("a message under an empty key neither hangs nor is lost", () => {
	const events = parse(
		chat({ "": user(null, "odd"), u: user(null, "Q"), n: bot("u", "A") }),
	);
	expect(texts(events).sort()).toEqual(["A", "Q", "odd"]);
});

test("taking everything takes a shared ancestor once", () => {
	const events = parse(
		chat({
			u: user(null, "Q"),
			a: bot("u", "A"),
			n: bot("u", "B"),
			x: user("gone", "stray"),
		}),
	);
	expect(reasons(events)).toEqual([]);
	expect(texts(events).sort()).toEqual(["A", "B", "Q", "stray"]);
});

test("a message known by its node's key is counted", () => {
	const events = parse(
		chat({ u: user(null, "Q"), n: bot("u", "A", { id: "m" }) }),
	);
	expect(events.filter((event) => event.type === "unknown")).toEqual([
		{ type: "unknown", what: "made-id:from-node" },
	]);
});

// The dry run counts a hashed id by its look, so it is not also reported.
test("a hashed id is not also counted as the node's key", () => {
	const events = parse(chat({ "": user(null, "odd") }, { current_node: "" }));
	expect(events.filter((event) => event.type === "unknown")).toEqual([]);
});

// A whole large file parsed only to name it needs as much memory again.
test.each([
	['[{"mapping":{', "chatgpt"],
	['[{"uuid":"c","messages":[', "claude"],
	['[{"uuid":"c","messages":[{"input":{"mapping":{', "claude"],
	['[{"uuid":"c","chat_messages":[', "claude"],
	['{"conversations":[{"mapping" : {', "chatgpt"],
	['[{"chat_messages":[{"input":{"mapping":{', "claude"],
	['[{"mapping":{"n":{"chat_messages":[', "chatgpt"],
	['[{"title":"mapping","chat_messages":[', "claude"],
])("an export is named from the start of its file: %s", (start, kind) => {
	expect(exportKind([entry("conversations.json", start)])).toBe(
		kind as "claude",
	);
});
