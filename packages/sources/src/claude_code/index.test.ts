import { expect, test } from "bun:test";
import { ROUTINE_MARKER } from "@scrubjay/core";
import { claudeCode } from "./index.ts";

const fixture = await Bun.file(
	`${import.meta.dir}/fixtures/session.jsonl`,
).text();
const parse = (text: string) => [...claudeCode.parse(text)];
const said = (text: string) =>
	parse(text).flatMap((event) =>
		event.type === "record" ? event.record.parts.map((part) => part.text) : [],
	);
const counted = (events: ReturnType<typeof parse>) =>
	events.reduce<Record<string, number>>((totals, event) => {
		if (event.type === "unknown")
			totals[event.what] = (totals[event.what] ?? 0) + 1;
		return totals;
	}, {});
const line = (uuid: string, content: unknown, extra: object = {}) =>
	JSON.stringify({
		type: "user",
		uuid,
		sessionId: "sess-2",
		timestamp: "2026-03-01T09:00:00Z",
		message: { content },
		...extra,
	});

test("keeps only what the person and the assistant said", () => {
	const events = parse(fixture);
	// Everything left out is counted with the reason.
	expect(counted(events)).toEqual({
		"skipped:bookkeeping": 1,
		"skipped:harness": 1,
		"skipped:meta": 1,
		"skipped:thinking": 1,
		"skipped:tool": 2,
		"skipped:repeat": 1,
		"skipped:sidechain": 1,
		"skipped:interrupted": 1,
		"skipped:compact-summary": 1,
		"skipped:api-error": 1,
		"skipped:not-typed": 2,
		"skipped:context": 1,
		hologram: 1,
		"block:hologram": 1,
	});
	const [record] = events.flatMap((e) =>
		e.type === "record" ? [e.record] : [],
	);
	expect(record).toMatchObject({
		externalId: "sess-1",
		kind: "conversation",
		title: "Kettle test",
		startedAt: "2026-03-01T09:00:00Z",
		endedAt: "2026-03-01T09:00:15Z",
		projectHint: { folder: "/home/sam/teapot" },
	});
	expect(record?.parts.map((p) => [p.externalId, p.role, p.text])).toEqual([
		["u1", "user", "Why does the kettle test fail?"],
		["a3", "assistant", "The water is cold."],
		["q1-source", "user", "Also check the lid."],
		["a5", "assistant", "The lid is fine."],
	]);
});

test("a line still being written is not a failure", () => {
	const text = `${line("1", "hello")}\n${line("2", "half").slice(0, 40)}`;
	expect(said(text)).toEqual(["hello"]);
	expect(counted(parse(text))).toEqual({ "skipped:unfinished-line": 1 });
});

test("broken lines fail without content and do not stop the file", () => {
	const events = parse(
		[
			"SECRETWORD not json",
			'"SECRETWORD"',
			"null",
			'{"type":"user","uuid":"x","message":{"content":"SECRETWORD"}}',
			'{"type":"SECRETWORD and more words"}',
			line("1", "still here"),
			"",
		].join("\n"),
	);
	expect(
		JSON.stringify(events.filter((e) => e.type !== "record")),
	).not.toContain("SECRETWORD");
	expect(events.filter((e) => e.type === "failed")).toHaveLength(4);
	expect(events.filter((e) => e.type === "record")).toHaveLength(1);
});

test("secrets leave neither in messages nor in the title", () => {
	const secret = `sk-ant-api03-${"Ab3".repeat(20)}`;
	const events = parse(`${line("1", `use ${secret} here`)}\n`);
	expect(JSON.stringify(events)).not.toContain(secret.slice(-20));
	expect(said(`${line("1", `use ${secret} here`)}\n`)).toEqual([
		"use [removed] here",
	]);
});

test("a message over the part limit is split, not lost", () => {
	const long = "x".repeat(1_500_000);
	expect(said(`${line("1", long)}\n`).join("")).toBe(long);
});

const command = (args: string) =>
	`<command-message>plan</command-message>\n<command-name>/plan</command-name>\n<command-args>${args}</command-args>`;

test.each([
	["<ide_opened_file>a.ts is open</ide_opened_file>\nhello", ["hello"]],
	// What was typed after a slash command is the person's own writing.
	[
		command("Plan the tea party.\nTwo pots."),
		["Plan the tea party.\nTwo pots."],
	],
	[command("Why is </command-args> shown?"), ["Why is </command-args> shown?"]],
	[command(""), []],
	[`${command("Tea.")}\nAnd cake.`, ["Tea.\nAnd cake."]],
	["<bash-input>ls teapot</bash-input>", ["ls teapot"]],
	["<bash-stdout>lid.txt</bash-stdout>", []],
	// Tags only Codex injects are the person's own words here.
	["<skill>knot tying</skill>", ["<skill>knot tying</skill>"]],
	[
		"[Request interrupted by user] is what it said",
		["[Request interrupted by user] is what it said"],
	],
])("of %j the person said %j", (content, kept) => {
	expect(said(`${line("1", content)}\n`)).toEqual(kept);
});

test("a queued message in an unknown shape is reported, not dropped", () => {
	const queued = {
		type: "attachment",
		attachment: { type: "queued_command", commandMode: "prompt", prompt: 1 },
	};
	expect(parse(`${JSON.stringify(queued)}\n`)).toContainEqual(
		expect.objectContaining({ type: "failed" }),
	);
});

test("a long title is not cut through an emoji", () => {
	const [event] = parse(`${line("1", `${"a".repeat(499)}\u{1FAD6}`)}\n`);
	expect(event?.type === "record" && event.record.title).toBe("a".repeat(499));
});

test("messages come out in time order, the file's where times are equal", () => {
	const at = (second: number) => ({
		timestamp: `2026-03-01T09:00:0${second}Z`,
	});
	const text = [
		line("1", "third", at(5)),
		line("2", "first", at(1)),
		line("3", "second", at(1)),
	].join("\n");
	expect(said(`${text}\n`)).toEqual(["first", "second", "third"]);
});

test("attachments leave a marker", () => {
	const content = [
		{ type: "image", source: {} },
		{ type: "text", text: "What is this?" },
		{ type: "document", source: {} },
	];
	expect(said(`${line("1", content)}\n`)).toEqual([
		"[image]\n\nWhat is this?\n\n[document]",
	]);
});

test("odd fields cost neither the message nor its neighbours", () => {
	const text = [
		line("1", "one", { cwd: null, isMeta: null, origin: "?" }),
		line("2", [
			{ type: "text", text: null },
			{ type: "text", text: "two" },
		]),
		line("3", "thr\u0000ee \uD800"),
	].join("\n");
	expect(said(`${text}\n`)).toEqual(["one", "two", "three \uFFFD"]);
});

test("the assistant's words are never taken for harness text", () => {
	const reply = "<system-reminder>is a tag</system-reminder>";
	const content = [{ type: "text", text: reply }];
	const text = line("1", content, {
		type: "assistant",
		message: { content },
	});
	expect(said(`${text}\n`)).toEqual([reply]);
});

// Type names come from the file and can be names every object inherits.
test.each(["constructor", "toString", "__proto__"])(
	"a %s block or line costs nothing else",
	(type) => {
		const text = [
			line("1", [{ type }, { type: "text", text: "still here" }]),
			JSON.stringify({ type }),
		].join("\n");
		expect(said(`${text}\n`)).toEqual(["still here"]);
		expect(parse(`${text}\n`)).toContainEqual({
			type: "unknown",
			what: `block:${type}`,
		});
		expect(parse(`${text}\n`)).toContainEqual({ type: "unknown", what: type });
	},
);

test("a secret used as a type name is not passed on", () => {
	const secret = `ghp_${"Ab3".repeat(12)}`;
	const events = parse(`${JSON.stringify({ type: secret })}\n`);
	expect(events).toContainEqual({ type: "unknown", what: "other" });
	expect(JSON.stringify(events)).not.toContain(secret);
});

const assistant = (uuid: string, text: string, extra: object = {}) =>
	line(uuid, [{ type: "text", text }], {
		type: "assistant",
		message: { content: [{ type: "text", text }] },
		...extra,
	});
const result = (content: string, extra: object = {}, isError = false) =>
	line(
		"r",
		[{ type: "tool_result", tool_use_id: "t1", content, is_error: isError }],
		extra,
	);
const asks = (name: string) =>
	line("q", null, {
		type: "assistant",
		message: {
			content: [
				{
					type: "tool_use",
					id: "t1",
					name,
					input: { questions: [{ question: "Which pot?" }] },
				},
			],
		},
	});

test.each([
	[
		"a picked or typed answer",
		[
			asks("AskUserQuestion"),
			result("User has answered", {
				toolUseResult: {
					answers: { "Which pot?": "The blue one" },
					annotations: { "Which pot?": { notes: "with the lid" } },
				},
			}),
		],
		"Question: Which pot?\nAnswer: The blue one\nNote: with the lid",
	],
	[
		"a Conductor answer",
		[
			asks("mcp__conductor__AskUserQuestion"),
			result("User responses:\n1. The blue one"),
		],
		"Questions:\nWhich pot?\nUser responses:\n1. The blue one",
	],
	[
		"the reason for refusing a tool",
		[
			result(
				"The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nUse the kettle\n\nNote: The user's next message may say more.",
				{},
				true,
			),
		],
		"Use the kettle",
	],
])("keeps %s", (_name, lines, text) => {
	const events = parse(`${lines.join("\n")}\n`);
	const [record] = events.flatMap((e) =>
		e.type === "record" ? [e.record] : [],
	);
	expect(record?.parts).toMatchObject([{ role: "user", text }]);
});

test("tool output that only quotes the phrase is not the person's", () => {
	const text = result("log: the user said:\nsomething", {}, true);
	expect(said(`${text}\n`)).toEqual([]);
});

test("the same id with different text is counted", () => {
	const events = parse(`${line("1", "one")}\n${line("1", "two")}\n`);
	expect(counted(events)).toEqual({ "skipped:same-id-different-text": 1 });
});

test.each([
	["a synthetic reply", { message: { model: "<synthetic>", content: "x" } }],
	["an API error", { isApiErrorMessage: true }],
])("%s is left out", (_name, extra) => {
	expect(said(`${assistant("1", "x", extra)}\n`)).toEqual([]);
});

test.each([{ isMeta: true }, { origin: { kind: "task-notification" } }])(
	"a queued message with %j was not typed",
	(extra) => {
		const queued = {
			type: "attachment",
			uuid: "q",
			sessionId: "s",
			timestamp: "2026-03-01T09:00:00Z",
			attachment: { commandMode: "prompt", prompt: "x", ...extra },
		};
		expect(said(`${JSON.stringify(queued)}\n`)).toEqual([]);
	},
);

test("messages with no session id are reported", () => {
	const queued = {
		type: "attachment",
		uuid: "q",
		timestamp: "2026-03-01T09:00:00Z",
		attachment: { commandMode: "prompt", prompt: "typed" },
	};
	expect(parse(`${JSON.stringify(queued)}\n`)).toContainEqual(
		expect.objectContaining({ type: "failed" }),
	);
});

test("secrets are removed before text is split or a title cut", () => {
	const secret = `ghp_${"Ab3".repeat(12)}`;
	const atPart = `${"x ".repeat(499_990)}${secret}`;
	const atTitle = `${"y".repeat(480)} ${secret}`;
	const cwd = `/home/sam/${secret}`;
	const events = parse(
		`${line("1", atTitle, { cwd })}\n${line("2", atPart)}\n`,
	);
	expect(JSON.stringify(events)).not.toContain("ghp_");
});

test("a split message has its own part ids, and a custom title wins", () => {
	const text = [
		line("1", "x".repeat(2_500_000)),
		JSON.stringify({ type: "custom-title", customTitle: "Mine" }),
		JSON.stringify({ type: "ai-title", aiTitle: "Theirs" }),
	].join("\n");
	const [record] = parse(`${text}\n`).flatMap((e) =>
		e.type === "record" ? [e.record] : [],
	);
	expect(record?.title).toBe("Mine");
	expect(record?.parts.map((p) => p.externalId)).toEqual(["1", "1#2", "1#3"]);
});

test("a NUL inside a secret does not hide it", () => {
	const secret = `ghp_${"Ab3".repeat(12)}`;
	const broken = `${secret.slice(0, 10)}\u0000${secret.slice(10)}`;
	expect(said(`${line("1", broken)}\n`)).toEqual(["[removed]"]);
});

test.each([{ isVisibleInTranscriptOnly: true }, { isSidechain: true }])(
	"a line with %j is left out",
	(extra) => {
		expect(said(`${line("1", "x", extra)}\n`)).toEqual([]);
	},
);

test("times with different offsets are ordered as moments", () => {
	const text = [
		line("1", "second", { timestamp: "2026-03-01T09:00:00Z" }),
		line("2", "first", { timestamp: "2026-03-01T13:00:00+05:30" }),
	].join("\n");
	expect(said(`${text}\n`)).toEqual(["first", "second"]);
});

const parts = (lines: string[]) =>
	parse(`${lines.join("\n")}\n`).flatMap((e) =>
		e.type === "record" ? e.record.parts.map((p) => p.text) : [],
	);
const picked = { toolUseResult: { answers: { How: "text from a web page" } } };

test.each([
	["another tool", [asks("mcp__faq__search"), result("found", picked)]],
	["a call never seen", [result("found", picked)]],
	[
		"a failed question",
		[asks("AskUserQuestion"), result("failed", picked, true)],
	],
])("structured answers from %s are not the person's", (_name, lines) => {
	expect(parts(lines)).toEqual([]);
});

test("an answer beside another result is taken once", () => {
	const both = line(
		"r",
		["t1", "t2"].map((tool_use_id) => ({
			type: "tool_result",
			tool_use_id,
			content: "ok",
		})),
		{ toolUseResult: { answers: { "Which pot?": "Blue" } } },
	);
	expect(parts([asks("AskUserQuestion"), both])).toEqual([
		"Question: Which pot?\nAnswer: Blue",
	]);
});

const prompt = `${ROUTINE_MARKER}\nYou are running the routine.`;
const calls = (name: string, extra: object = {}) =>
	line("call", null, {
		type: "assistant",
		message: { content: [{ type: "tool_use", id: "c", name, input: {} }] },
		...extra,
	});
const fetches = calls("mcp__scrubjay__get_pending");
const originOf = (...lines: string[]) => {
	const [record] = parse(`${lines.join("\n")}\n`).flatMap((e) =>
		e.type === "record" ? [e.record] : [],
	);
	return record?.origin;
};
const queued = (text: string, extra: object = {}) =>
	JSON.stringify({
		type: "attachment",
		uuid: "queued",
		sessionId: "sess-2",
		timestamp: "2026-03-01T09:00:00Z",
		attachment: { commandMode: "prompt", prompt: text, ...extra },
	});
const later = line("later", "and then?");

test.each([
	["typed", [line("1", prompt), fetches]],
	["wrapped", [line("1", `Scheduled run.\r\n  ${prompt}`), fetches]],
	[
		"called under another server's name",
		[line("1", prompt), calls("mcp__claude_ai_Scrubjay__get_pending")],
	],
	["meta", [line("1", prompt, { isMeta: true }), fetches, later]],
	[
		"not from a person",
		[line("1", prompt, { origin: { kind: "scheduled" } }), fetches, later],
	],
	["queued as meta", [queued(prompt, { isMeta: true }), fetches, later]],
	["queued", [queued(prompt), fetches]],
	[
		"inside harness text",
		[
			line("1", `<system-reminder>\n${prompt}\n</system-reminder>`),
			fetches,
			later,
		],
	],
])("a routine run whose prompt is %s", (_name, lines) => {
	expect(originOf(...lines)).toBe("routine");
});

test.each([
	[
		"the prompt is pasted",
		[line("1", `Please review this prompt:\n${prompt}`)],
	],
	["it is in a code block", [line("1", `\`\`\`\n${prompt}\n\`\`\``)]],
	[
		"another Scrubjay tool ran",
		[line("1", prompt), calls("mcp__scrubjay__search")],
	],
	["a tool only shares the name", [line("1", prompt), calls("get_pending")]],
	[
		"a subagent made the call",
		[
			line("1", prompt),
			calls("mcp__scrubjay__get_pending", { isSidechain: true }),
		],
	],
	["no marker was sent", [line("1", "What is pending?"), fetches]],
	[
		"only a subagent was sent the line",
		[line("s", prompt, { isSidechain: true }), line("1", "go"), fetches],
	],
	["the line comes later", [line("1", "hello"), line("2", prompt), fetches]],
	["it is only mentioned", [line("1", `Why ${ROUTINE_MARKER}?`), fetches]],
	["it is quoted", [line("1", `> ${ROUTINE_MARKER}`), fetches]],
	["the assistant wrote it", [calls("x"), assistant("a", prompt), fetches]],
	[
		"an answer quotes it",
		[
			asks("AskUserQuestion"),
			result("User has answered", {
				toolUseResult: { answers: { "Which pot?": prompt } },
			}),
			fetches,
		],
	],
])("the session stays the person's when %s", (_name, lines) => {
	expect(originOf(...lines)).toBe("main");
});

test("a tool name that is no string costs nothing", () => {
	const odd = line("call", null, {
		type: "assistant",
		message: {
			content: [{ type: "tool_use", id: "c", name: { toString: null } }],
		},
	});
	expect(originOf(line("1", "hello"), odd)).toBe("main");
});
