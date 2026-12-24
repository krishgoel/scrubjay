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
const counted = (events: SourceEvent[]) =>
	events.flatMap((e) => (e.type === "unknown" ? [e.what] : []));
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
		[],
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

	test("empty or overlong ids are replaced, and repeats reported", () => {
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
		expect(texts(twice)).toEqual(["Q"]);
		expect(reasons(twice)).toEqual(["repeated message id"]);
		const unnamed = parse({ ...chat({ n: q }), conversation_id: undefined });
		expect(records(unnamed)[0]?.externalId).toBe("chat:n");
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
