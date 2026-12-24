import { describe, expect, test } from "bun:test";
import type { SourceEvent } from "@scrubjay/core";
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
		["block:unreadable", "block:unreadable", "skipped:unreadable-attachment"],
	],
	["a repeated id", [q, msg("q", "human", { text: "again" })], ["Q"], []],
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
