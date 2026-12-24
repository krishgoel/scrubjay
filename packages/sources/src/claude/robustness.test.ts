import { describe, expect, test } from "bun:test";
import type { SourceEvent } from "@scrubjay/core";
import { exportKind } from "../detect.ts";
import { entry } from "../testing/entries.ts";
import { claude } from "./index.ts";

type Extra = Record<string, unknown>;
const at = (second: number, micros = "000000") =>
	`2026-03-07T09:00:0${second}.${micros}+00:00`;
const msg = (uuid: unknown, sender: string, extra: Extra = {}) => ({
	uuid,
	sender,
	created_at: at(1),
	...extra,
});
const block = (text: unknown) => ({ type: "text", text });
const tool = (name: string, input?: unknown) => ({
	type: "tool_use",
	name,
	input,
});
const q = msg("q", "human", { text: "Q" });
const reply = (content: unknown[], extra: Extra = {}) =>
	msg("a", "assistant", { content, ...extra });
const chat = (messages: unknown[], extra: Extra = {}) => ({
	uuid: "c",
	name: "n",
	created_at: at(0),
	chat_messages: messages,
	...extra,
});
const parse = (...chats: unknown[]) => [
	...(claude.parse([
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

const placeholder =
	"```\nThis block is not supported on your current device yet.\n```";

// name, messages, texts kept, types counted
const cases: [string, unknown[], string[], string[]][] = [
	[
		"a connector call with a list inside",
		[
			q,
			reply([
				block("A"),
				tool("mcp__docs__append", { content: [{ type: "paragraph" }] }),
			]),
		],
		["Q", "A"],
		["skipped:tool-call"],
	],
	[
		"a tool input that is a list",
		[q, reply([block("A"), tool("x:y", [1])])],
		["Q", "A"],
		["skipped:tool-call"],
	],
	[
		"another tool's `content`",
		[q, reply([block("A"), tool("send_mail", { content: "not said" })])],
		["Q", "A"],
		["skipped:tool-call"],
	],
	[
		"reasoning copied into `text`",
		[
			msg("q", "assistant", {
				text: "hm A",
				content: [{ type: "thinking", thinking: "hm" }, block("A")],
			}),
		],
		["A"],
		["skipped:reasoning"],
	],
	[
		"a message without a time stays with the one before it",
		[
			msg("a", "human", { text: "A", created_at: at(2) }),
			msg("b", "human", { text: "B", created_at: null }),
			msg("c", "human", { text: "C", created_at: at(1) }),
		],
		["C", "A", "B"],
		[],
	],
	[
		"a writing tool without words",
		[q, reply([block("A"), tool("create_file", { file_text: { a: 1 } })])],
		["Q", "A"],
		["skipped:tool-call"],
	],
	[
		"a rewritten document and edits to it",
		[
			q,
			reply([
				tool("artifacts", { command: "create", content: "v1" }),
				tool("artifacts", { command: "update", new_str: "x" }),
				tool("artifacts", { command: "rewrite", content: "v2" }),
				tool("str_replace", { new_str: "x" }),
				tool("Edit", { new_string: "x" }),
			]),
		],
		["Q", "v1\nv2"],
		["skipped:document-edit", "skipped:document-edit", "skipped:document-edit"],
	],
	[
		"a file Claude created",
		[q, reply([tool("create_file", { file_text: "doc" })])],
		["Q", "doc"],
		[],
	],
	[
		"a widget",
		[q, reply([tool("visualize:show_widget", { widget_code: "<svg/>" })])],
		["Q"],
		["skipped:widget"],
	],
	[
		"reasoning, results and context",
		[
			q,
			reply([
				{ type: "thinking", thinking: "hm" },
				{ type: "tool_result" },
				{ type: "injected_prompt_block" },
				{ type: "token_budget" },
				block("A"),
			]),
		],
		["Q", "A"],
		[
			"skipped:reasoning",
			"skipped:tool-result",
			"skipped:injected-context",
			"skipped:token-budget",
		],
	],
	[
		"an empty text block beside real words",
		[msg("q", "human", { text: "words", content: [block("")] })],
		["words"],
		[],
	],
	[
		"more words in text than in the blocks",
		[msg("q", "human", { text: "one\ntwo", content: [block("one")] })],
		["one\ntwo"],
		["text-differs-from-content"],
	],
	[
		"more words in the blocks than in text",
		[msg("q", "human", { text: "one", content: [block("one two")] })],
		["one two"],
		["text-differs-from-content"],
	],
	[
		"text and blocks with nothing in common",
		[msg("q", "human", { text: "one", content: [block("two")] })],
		["two\none"],
		["text-differs-from-content"],
	],
	[
		"the placeholder for a tool call",
		[
			q,
			reply([tool("web_search", {})], { text: placeholder }),
			msg("b", "assistant", {
				text: `A\n${placeholder}`,
				content: [block("A"), tool("web_search")],
			}),
		],
		["Q", "A"],
		["skipped:tool-call", "skipped:tool-call"],
	],
	[
		"a nameless file",
		[msg("q", "human", { text: "Q", files: [{ file_uuid: "f" }] })],
		["Q"],
		["skipped:nameless-file"],
	],
	[
		"an attachment without text",
		[
			msg("q", "human", {
				text: "Q",
				attachments: [{ file_name: "scan.pdf", extracted_content: "" }],
			}),
		],
		["Q\n[file: scan.pdf]"],
		["skipped:attachment-without-text"],
	],
	[
		"odd entries beside good ones",
		[
			msg("q", "human", {
				text: 5,
				content: [block("Q"), null, { type: 7 }],
				attachments: [null],
				files: "x",
			}),
		],
		["Q"],
		[
			"block:unreadable",
			"block:unreadable",
			"block:unreadable",
			"skipped:unreadable-attachment",
			"skipped:unreadable-file",
		],
	],
	["a repeated id", [q, q], ["Q"], []],
	[
		"times that differ below a millisecond",
		[
			msg("a", "assistant", { text: "second", created_at: at(1, "000900") }),
			msg("b", "human", { text: "first", created_at: at(1, "000100") }),
		],
		["first", "second"],
		[],
	],
	[
		"a child listed and dated before its parent",
		[
			msg("a", "assistant", {
				text: "answer",
				parent_message_uuid: "q",
				created_at: at(1),
			}),
			msg("q", "human", { text: "question", created_at: at(2) }),
		],
		["question", "answer"],
		[],
	],
	[
		"parents in a loop",
		[
			msg("a", "human", { text: "A", parent_message_uuid: "b" }),
			msg("b", "human", { text: "B", parent_message_uuid: "a" }),
		],
		["B", "A"],
		[],
	],
	[
		"a message without a time",
		[msg("q", "human", { text: "Q", created_at: null })],
		["Q"],
		[],
	],
];

test.each(cases)("%s", (_, messages, kept, types) => {
	const events = parse(chat(messages));
	expect(texts(events)).toEqual(kept);
	expect(counted(events)).toEqual(types);
});

describe("one odd field never costs the chat", () => {
	test("a title that is not text, a missing date and a `messages` key", () => {
		const [record] = records(
			parse({ uuid: "c", name: 5, updated_at: "soon", messages: [q] }),
		);
		expect(record).toMatchObject({
			title: "Q",
			startedAt: "2026-03-07T09:00:01.000Z",
		});
		expect(record?.endedAt).toBeUndefined();
	});

	test("a chat without a date takes the earliest, not the first listed", () => {
		const [record] = records(
			parse(
				chat(
					[
						msg("a", "human", {
							text: "A",
							parent_message_uuid: "q",
							created_at: at(1),
						}),
						msg("q", "human", { text: "Q", created_at: at(2) }),
					],
					{ created_at: undefined },
				),
			),
		);
		expect(record?.startedAt).toBe("2026-03-07T09:00:01.000Z");
	});

	test("pasted documents with no message id are each kept", () => {
		const paste = (extracted_content: string) =>
			msg(undefined, "human", {
				attachments: [{ file_name: "a.txt", extracted_content }],
			});
		const events = parse(chat([paste("one"), paste("two")]));
		expect(reasons(events)).toEqual([]);
		expect(texts(events)).toHaveLength(2);
	});

	test("an id that cannot be stored or put in a link does not stop the list", () => {
		const events = parse(
			chat([q], { uuid: "a\ud800" }),
			chat([q], { uuid: "\0" }),
			chat([q]),
		);
		expect(records(events)).toHaveLength(3);
	});

	test("a split piece never takes another message's id", () => {
		const events = parse(
			chat([
				msg("m", "human", { text: "x".repeat(1_000_001) }),
				msg("m:1", "human", { text: "other" }),
			]),
		);
		const ids = records(events).flatMap((r) =>
			r.parts.map((p) => p.externalId),
		);
		expect(new Set(ids).size).toBe(3);
	});

	test("a blank title gives way to the first prompt", () => {
		expect(records(parse(chat([q], { name: "  " })))[0]?.title).toBe("Q");
	});

	test("ids that are missing or too long are made from what is there", () => {
		const long = "x".repeat(301);
		const [record] = records(
			parse(
				chat(
					[
						msg(long, "human", { text: "Q" }),
						msg(null, "human", { text: "R" }),
					],
					{ uuid: undefined },
				),
			),
		);
		const ids = record?.parts.map((p) => p.externalId) ?? [];
		expect(ids[0]).toStartWith("sha256:");
		expect(ids[1]).toStartWith("sha256:");
		expect(new Set(ids).size).toBe(2);
		expect(record?.externalId).toBe(`chat:${ids[0]}`);
		expect(record?.url).toBeUndefined();
	});

	test("repeats, empty chats and chats without a time are reported", () => {
		const again = parse(chat([q, q]));
		expect(reasons(again)).toEqual(["repeated message id"]);
		expect(counted(parse(chat([])))).toEqual([
			"skipped:thread-without-messages",
		]);
		const undated = parse(
			chat([msg("q", "human", { text: "Q", created_at: null })], {
				created_at: null,
			}),
		);
		expect(reasons(undated)).toEqual(["conversation has no time"]);
		expect(reasons(parse({ uuid: "c" }))).toEqual([
			"conversation has no message list",
		]);
		expect(reasons(parse({ uuid: "c", mapping: {} }))).toEqual([
			"not a Claude conversation",
		]);
		expect(reasons(parse(null))).toEqual(["value: invalid_type"]);
	});

	test("files that are not read are counted by kind", () => {
		const events = [
			...(claude.parse([
				entry("conversations.json", []),
				entry("projects.json", []),
				entry("memories.json", []),
				entry("users.json", []),
			]) as Iterable<SourceEvent>),
		];
		expect(reasons(events)).toEqual([]);
		expect(counted(events)).toEqual([
			"skipped:unread-file:project",
			"skipped:unread-file:memory",
			"skipped:unread-file:account",
		]);
	});

	test("a ChatGPT export is not claimed", () => {
		expect(claude.detect(["conversations.json", "export_manifest.json"])).toBe(
			false,
		);
		expect(claude.detect(["conversations-000.json"])).toBe(false);
		expect(claude.detect(["projects.json"])).toBe(false);
	});
});

// Names, messages, texts kept, types counted: the second review's cases.
const more: [string, unknown[], string[], string[]][] = [
	[
		"`content` that is a plain string",
		[msg("q", "human", { content: "plain words" })],
		["plain words"],
		[],
	],
	[
		"a text block whose text is not text",
		[q, reply([{ type: "text", text: { value: "x" } }, block("A")])],
		["Q", "A"],
		["block:unreadable"],
	],
	[
		"`content` of the wrong shape",
		[msg("q", "human", { text: "Q", content: { value: "x" } })],
		["Q"],
		["block:unreadable"],
	],
	[
		"reasoning that is not at the start of `text`",
		[
			msg("q", "assistant", {
				text: "I am here",
				content: [{ type: "thinking", thinking: "a" }],
			}),
		],
		["I am here"],
		["skipped:reasoning"],
	],
	[
		"two replies to one message",
		[
			q,
			msg("a", "assistant", { text: "A", parent_message_uuid: "q" }),
			msg("b", "assistant", { text: "B", parent_message_uuid: "q" }),
		],
		["Q", "A", "B"],
		["branches:all-imported"],
	],
	[
		"an empty message",
		[q, msg("e", "assistant")],
		["Q"],
		["skipped:message-without-text"],
	],
	[
		"an answer listed before its question at the same time",
		[
			msg("a1", "assistant", { text: "A1" }),
			msg("q1", "human", { text: "Q1" }),
		],
		["Q1", "A1"],
		[],
	],
	[
		"pairs already in order at the same time",
		[
			msg("q1", "human", { text: "Q1" }),
			msg("a1", "assistant", { text: "A1" }),
			msg("q2", "human", { text: "Q2" }),
			msg("a2", "assistant", { text: "A2" }),
		],
		["Q1", "A1", "Q2", "A2"],
		[],
	],
	[
		"an answer with a parent link is left where it is",
		[
			msg("a1", "assistant", { text: "A1", parent_message_uuid: "gone" }),
			msg("q1", "human", { text: "Q1" }),
		],
		["A1", "Q1"],
		[],
	],
	[
		"the `Write` tool",
		[q, reply([tool("Write", { content: "doc" })])],
		["Q", "doc"],
		[],
	],
	[
		"a document when `text` says more than the blocks",
		[
			msg("a", "assistant", {
				text: "one two",
				content: [block("one"), tool("Write", { content: "doc" })],
			}),
		],
		["one two\ndoc"],
		["text-differs-from-content"],
	],
	[
		"an attachment with neither name nor text",
		[msg("q", "human", { text: "Q", attachments: [{}] })],
		["Q"],
		["skipped:nameless-file"],
	],
];

test.each(more)("%s", (_, messages, kept, types) => {
	const events = parse(chat(messages));
	expect(reasons(events)).toEqual([]);
	expect(texts(events)).toEqual(kept);
	expect(counted(events)).toEqual(types);
});

test.each([
	["objects", (inner: string) => `{"0":${inner}}`],
	["arrays", (inner: string) => `[${inner}]`],
])("a message time of nested %s does not stop the import", (_, wrap) => {
	let time = "1";
	for (let depth = 0; depth < 100_000; depth++) time = wrap(time);
	const chats = JSON.stringify([chat([msg("q", "human", { text: "Q" })])]);
	const data = Buffer.from(
		chats.replace(`"created_at":"${at(1)}"`, `"created_at":${time}`),
	);
	const events = [
		...(claude.parse([
			{ ...entry("conversations.json", 0), read: () => data },
		]) as Iterable<SourceEvent>),
	];
	expect(texts(events)).toEqual(["Q"]);
});

test("one id with different words keeps them all; exact copies collapse", () => {
	const same = (text: string) => msg("q", "human", { text });
	const events = parse(
		chat([same("one"), same("two"), same("two"), same("3")]),
	);
	expect(texts(events)).toEqual(["one", "two", "3"]);
	expect(reasons(events)).toEqual(["repeated message id"]);
});

test("messages without ids are told apart by time and sender", () => {
	const bare = (sender: string, second: number) =>
		msg(undefined, sender, { text: "same", created_at: at(second) });
	const events = parse(
		chat([bare("human", 1), bare("human", 2), bare("assistant", 2)]),
	);
	expect(texts(events)).toHaveLength(3);
});

test("a long name, the end time and a file that is not a list", () => {
	const [record] = records(
		parse(chat([q], { name: "n".repeat(600), updated_at: at(9) })),
	);
	expect(record?.title).toHaveLength(500);
	expect(record?.endedAt).toBe("2026-03-07T09:00:09.000Z");
	const events = claude.parse([
		entry("conversations.json", {}),
	]) as Iterable<SourceEvent>;
	expect(reasons([...events])).toEqual(["not a list of conversations"]);
});

test("very many file names are added at once", () => {
	const files = Array.from({ length: 100_000 }, (_, n) => ({
		file_name: `${n}`,
	}));
	const start = performance.now();
	parse(chat([msg("q", "human", { files })]));
	expect(performance.now() - start).toBeLessThan(2000);
}, 60_000);

test("numbered files are read", () => {
	const events = claude.parse([
		entry("conversations-000.json", [chat([q])]),
	]) as Iterable<SourceEvent>;
	expect(texts([...events])).toEqual(["Q"]);
});

const claudeChats = [{ chat_messages: [] }];
test.each([
	[
		"an empty first file",
		[
			["conversations.json", []],
			["conversations.json", claudeChats],
		],
	],
	[
		"a `user.json` among its files",
		[
			["conversations.json", claudeChats],
			["user.json", {}],
		],
	],
	["a numbered file", [["conversations-000.json", claudeChats]]],
] as [string, [string, unknown][]][])(
	"a Claude export with %s is recognised",
	(_, files) => {
		const entries = files.map(([name, value]) => entry(name, value));
		expect(exportKind(entries)).toBe("claude");
	},
);

test("a memory-only export is told what it is", () => {
	const entries = [entry("memories.json", []), entry("users.json", [])];
	expect(exportKind(entries)).toBe("claude");
	const events = [...(claude.parse(entries) as Iterable<SourceEvent>)];
	expect(reasons(events)).toEqual([
		"this export holds only memory, which is not imported",
	]);
});

test("an id made for a message does not depend on the others", () => {
	const bare = (sender: string) => msg(undefined, sender, { text: "same" });
	const ids = (messages: unknown[]) =>
		records(parse(chat(messages))).flatMap((r) =>
			r.parts.map((p) => p.externalId),
		);
	expect(ids([bare("human"), bare("assistant")])[1]).toBe(
		ids([bare("assistant")])[0] as string,
	);
});

test("a gap in numbered files is reported", () => {
	const events = claude.parse([
		entry("conversations-000.json", []),
		entry("conversations-002.json", []),
	]) as Iterable<SourceEvent>;
	expect(reasons([...events])).toEqual([
		"a numbered conversations file is missing",
	]);
});

test("an answer and the next question at one time stay in place", () => {
	const said = (id: string, sender: string, second: number) =>
		msg(id, sender, { text: id, created_at: at(second) });
	const events = parse(
		chat([
			said("q1", "human", 1),
			said("a1", "assistant", 2),
			said("q2", "human", 2),
			said("a2", "assistant", 3),
		]),
	);
	expect(texts(events)).toEqual(["q1", "a1", "q2", "a2"]);
});

test("a title taken from the first prompt is kept to 80 characters", () => {
	const long = msg("q", "human", { text: "p".repeat(200) });
	const [record] = records(parse(chat([long], { name: "" })));
	expect(record?.title).toBe("p".repeat(80));
});

test("a memory-only export in the newer layout is recognised", () => {
	const entries = [entry("memories/0a1b.json", {}), entry("users.json", [])];
	expect(exportKind(entries)).toBe("claude");
	expect(
		reasons([...(claude.parse(entries) as Iterable<SourceEvent>)]),
	).toEqual(["this export holds only memory, which is not imported"]);
	const beside = [
		entry("memories/0a1b.json", {}),
		entry("conversations.json", []),
	];
	expect(reasons([...(claude.parse(beside) as Iterable<SourceEvent>)])).toEqual(
		[],
	);
});

test.each([
	["on its own", [["ttl/x/prod-grok-backend.json", {}]], "grok"],
	[
		"beside a Claude conversations file",
		[
			["prod-grok-backend.json", {}],
			["conversations.json", [{ chat_messages: [] }]],
		],
		"claude",
	],
] as [string, [string, unknown][], string][])(
	"a Grok file %s",
	(_, files, kind) => {
		const entries = files.map(([name, value]) => entry(name, value));
		expect(exportKind(entries)).toBe(kind as "grok");
	},
);

test("memory beside projects is not memory alone", () => {
	const entries = [entry("memories.json", []), entry("projects.json", [])];
	expect(exportKind(entries)).toBe("claude");
	const events = [...(claude.parse(entries) as Iterable<SourceEvent>)];
	expect(reasons(events)).toEqual(["no conversations file in this export"]);
});
