import { expect, test } from "bun:test";
import { ROUTINE_MARKER } from "@scrubjay/core";
import { codex } from "./index.ts";

const fixture = await Bun.file(
	`${import.meta.dir}/fixtures/rollout.jsonl`,
).text();
const parse = (text: string) => [...codex.parse(text)];
const counted = (events: ReturnType<typeof parse>) =>
	events.reduce<Record<string, number>>((totals, event) => {
		if (event.type === "unknown")
			totals[event.what] = (totals[event.what] ?? 0) + 1;
		return totals;
	}, {});
const meta = (payload: object) =>
	JSON.stringify({
		timestamp: "2026-03-01T09:00:00Z",
		type: "session_meta",
		payload: { id: "thread-2", ...payload },
	});
const message = (text: string) =>
	JSON.stringify({
		timestamp: "2026-03-01T09:00:01Z",
		type: "response_item",
		payload: {
			type: "message",
			role: "user",
			content: [{ type: "input_text", text }],
		},
	});

test("keeps only what the person and the assistant said", () => {
	const events = parse(fixture);
	expect(counted(events)).toEqual({
		"skipped:developer": 1,
		"skipped:harness": 2,
		"skipped:event": 1,
		"skipped:thinking": 1,
		"skipped:tool": 4,
		"skipped:bookkeeping": 1,
		"item:hologram": 1,
		hologram: 1,
	});
	const [record] = events.flatMap((e) =>
		e.type === "record" ? [e.record] : [],
	);
	expect(record).toMatchObject({
		externalId: "thread-1",
		title: "Why does the kettle test fail?",
		projectHint: { folder: "/home/sam/teapot" },
	});
	// A message with no id is named by its time and line, which stay put.
	expect(record?.parts.map((p) => [p.externalId, p.role, p.text])).toEqual([
		["m2", "user", "Why does the kettle test fail?"],
		["2026-03-01T09:00:09Z/11", "assistant", "The water is cold."],
	]);
});

test("a subagent's own session is not imported", () => {
	const source = { subagent: { thread_spawn: {} } };
	expect(parse(`${meta({ source })}\n${message("delegated")}\n`)).toEqual([
		{ type: "unknown", what: "skipped:subagent-session" },
	]);
});

test("broken lines fail without content, and secrets are removed", () => {
	const secret = `ghp_${"Ab3".repeat(12)}`;
	const events = parse(
		`${meta({})}\nSECRETWORD\n{"type":"response_item","payload":{"type":"message","role":"user","content":"SECRETWORD"}}\n${message(`token ${secret}`)}\n`,
	);
	expect(events.filter((e) => e.type === "failed")).toHaveLength(2);
	expect(JSON.stringify(events)).not.toContain("SECRETWORD");
	expect(JSON.stringify(events)).not.toContain(secret);
});

test("attachments are marked, and typed text is not taken for a tool's", () => {
	const typed = "[external_agent_tool_call: Bash] why is this in my log?";
	const content = [
		{ type: "input_text", text: "<image name=[Image #1]>" },
		{ type: "input_image", image_url: "data:" },
		{ type: "input_text", text: "</image>" },
		{ type: "input_text", text: typed },
		{ type: "hologram" },
	];
	const line = JSON.stringify({
		timestamp: "2026-03-01T09:00:01Z",
		type: "response_item",
		payload: { type: "message", role: "user", content },
	});
	const events = parse(`${meta({})}\n${line}\n`);
	expect(counted(events)).toMatchObject({ "block:hologram": 1 });
	expect(
		events.flatMap((e) => (e.type === "record" ? e.record.parts : [])),
	).toMatchObject([{ text: `[image]\n\n${typed}` }]);
});

test.each([
	["<turn_aborted>stopped</turn_aborted>\nhello", ["hello"]],
	["<skill>\n<name>knots</name>\n</skill>", []],
	// The command was typed; its output was not.
	[
		"<user_shell_command>\n<command>ls teapot</command>\n<result>lid.txt</result>\n</user_shell_command>",
		["ls teapot"],
	],
	// A tag inside the command is part of it.
	[
		"<user_shell_command>\n<command>grep '</command>' log.xml</command>\n<result>\n</command>\n</result>\n</user_shell_command>",
		["grep '</command>' log.xml"],
	],
])("of %j the person said %j", (text, kept) => {
	const events = parse(`${meta({})}\n${message(text)}\n`);
	expect(
		events.flatMap((e) =>
			e.type === "record" ? e.record.parts.map((p) => p.text) : [],
		),
	).toEqual(kept);
});

// Type names come from the file and can be names every object inherits.
test.each(["constructor", "toString", "__proto__"])(
	"a %s block, item or line costs nothing else",
	(type) => {
		const item = (payload: object) =>
			JSON.stringify({
				timestamp: "2026-03-01T09:00:01Z",
				type: "response_item",
				payload,
			});
		const content = [{ type }, { type: "input_text", text: "still here" }];
		const events = parse(
			`${[
				meta({}),
				item({ type: "message", role: "user", content }),
				item({ type }),
				JSON.stringify({ type, payload: {} }),
			].join("\n")}\n`,
		);
		for (const what of [`block:${type}`, `item:${type}`, type])
			expect(events).toContainEqual({ type: "unknown", what });
		expect(
			events.flatMap((e) => (e.type === "record" ? e.record.parts : [])),
		).toMatchObject([{ text: "still here" }]);
	},
);

test.each([
	[
		"a shell command",
		`<user_shell_command><command>${"</command>".repeat(40_000)}`,
	],
	[
		"shell tags",
		`<user_shell_command>${"<command>".repeat(40_000)}</user_shell_command>`,
	],
	["instructions", `# AGENTS.md instructions${" ".repeat(200_000)}`],
])("hostile text shaped like %s cannot stall it", (_name, text) => {
	const start = performance.now();
	parse(`${meta({})}\n${message(text)}\n`);
	expect(performance.now() - start).toBeLessThan(2000);
});

const item = (payload: object, second = 1) =>
	JSON.stringify({
		timestamp: `2026-03-01T09:00:0${second}Z`,
		type: "response_item",
		payload,
	});
const reply = (text: string, extra: object = {}) =>
	item({
		type: "message",
		role: "assistant",
		content: [{ type: "output_text", text }],
		...extra,
	});
const partsOf = (...lines: string[]) =>
	parse(`${[meta({}), ...lines].join("\n")}\n`).flatMap((e) =>
		e.type === "record" ? e.record.parts : [],
	);

test("answers to the assistant's questions are kept", () => {
	const call = item({
		type: "function_call",
		name: "request_user_input",
		call_id: "c1",
		arguments: JSON.stringify({
			questions: [{ id: "pot", question: "Which pot?" }],
		}),
	});
	const output = item(
		{
			type: "function_call_output",
			call_id: "c1",
			output: JSON.stringify({
				answers: { pot: { answers: ["The blue one"] } },
			}),
		},
		2,
	);
	expect(partsOf(call, output)).toMatchObject([
		{
			externalId: "c1",
			role: "user",
			text: "Question: Which pot?\nAnswer: The blue one",
		},
	]);
});

test("answers in a copied session are kept", () => {
	const call = reply(
		"[external_agent_tool_call: AskUserQuestion]\ninput: {}\n[/external_agent_tool_call]",
	);
	const output = reply(
		'[external_agent_tool_result]\nYour questions have been answered: "Which pot?"="Blue"\n[/external_agent_tool_result]',
	);
	expect(partsOf(call, output)).toMatchObject([
		{
			role: "user",
			text: 'Your questions have been answered: "Which pot?"="Blue"',
		},
	]);
});

test("a copied message is dated by the turn, not by the copy", () => {
	const started = JSON.stringify({
		timestamp: "2026-05-01T00:00:00Z",
		type: "event_msg",
		payload: { type: "task_started", started_at: 1772355600 },
	});
	expect(partsOf(started, reply("old words"))).toMatchObject([
		{ saidAt: "2026-03-01T09:00:00.000Z" },
	]);
	// A message with an id was written here, at the line's own time.
	expect(partsOf(started, reply("new words", { id: "m" }))).toMatchObject([
		{ saidAt: "2026-03-01T09:00:01Z" },
	]);
});

test("only the first session_meta says whether a session is a subagent's", () => {
	const forked = meta({ id: "other", source: { subagent: {} } });
	const events = parse(
		`${meta({})}\n${message("mine")}\n${forked}\n${message("still mine")}\n`,
	);
	expect(events.find((e) => e.type === "record")).toMatchObject({
		record: { externalId: "thread-2", parts: [{}, {}] },
	});
});

test.each([
	[
		"has an id",
		"[external_agent_tool_call: x]\n[/external_agent_tool_call]",
		{ id: "m" },
	],
	["never closes", "[external_agent_tool_call: x] is what it printed", {}],
])(
	"a reply that %s is not taken for a copied tool call",
	(_name, text, extra) => {
		expect(partsOf(reply(text, extra))).toMatchObject([{ text }]);
	},
);

test("messages with no session id are reported", () => {
	expect(parse(`${message("typed")}\n`)).toContainEqual(
		expect.objectContaining({ type: "failed" }),
	);
});

test.each(["rollout-a.jsonl", "rollout-a.jsonl.zst"])("detects %s", (name) => {
	expect(codex.detect([name])).toBe(true);
});

test("system messages are the harness's, and an odd id costs nothing", () => {
	const system = item({
		type: "message",
		role: "system",
		content: [{ type: "input_text", text: "rules" }],
	});
	expect(partsOf(system, reply("kept", { id: 7 }))).toMatchObject([
		{ text: "kept" },
	]);
});

const toolCall = (name: string) =>
	reply(
		`[external_agent_tool_call: ${name}]\ninput: {}\n[/external_agent_tool_call]`,
	);
const toolOutput = (body: string, header = "") =>
	reply(
		`[external_agent_tool_result${header}]\n${body}\n[/external_agent_tool_result]`,
	);
const answeredText = 'Your questions have been answered: "Which pot?"="Blue"';
const refused =
	"The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nUse the kettle";

test.each([
	["no question was asked", [toolCall("Bash"), toolOutput(answeredText)]],
	[
		"the output is no answer",
		[toolCall("AskUserQuestion"), toolOutput("tool output")],
	],
	[
		"another result came first",
		[toolCall("AskUserQuestion"), toolOutput("done"), toolOutput(answeredText)],
	],
	["a successful output quotes a refusal", [toolOutput(refused)]],
])("a copied result is not the person's when %s", (_name, lines) => {
	expect(partsOf(...lines)).toEqual([]);
});

test("a copied refusal is the person's", () => {
	expect(partsOf(toolOutput(refused, ": error"))).toMatchObject([
		{ role: "user", text: "Use the kettle" },
	]);
});

test("a reply written here that looks like a copied answer stays a reply", () => {
	const text = `[external_agent_tool_result: error]\n${refused}`;
	expect(partsOf(reply(text, { id: "m" }))).toMatchObject([
		{ role: "assistant", text },
	]);
});

test("a copied answer is kept when another call follows the question", () => {
	expect(
		partsOf(
			toolCall("AskUserQuestion"),
			toolCall("Bash"),
			toolOutput(answeredText),
		),
	).toMatchObject([{ role: "user", text: answeredText }]);
});

const asked = (name: string) =>
	item({
		type: "function_call",
		name,
		call_id: "c1",
		arguments: JSON.stringify({
			questions: [
				{ id: "pot", question: "Which pot?" },
				{ id: "lid", question: "Which lid?" },
			],
		}),
	});
const given = (output: unknown) =>
	item({ type: "function_call_output", call_id: "c1", output }, 2);
const blue = JSON.stringify({ answers: { pot: { answers: ["Blue"] } } });

test("another tool's output is not the person's answer", () => {
	expect(partsOf(asked("web_search"), given(blue))).toEqual([]);
});

test("one malformed answer is counted and costs no other", () => {
	const output = JSON.stringify({
		answers: { pot: { answers: ["Blue"] }, lid: { answers: 7 } },
	});
	const lines = [asked("request_user_input"), given(output)];
	expect(partsOf(...lines)).toMatchObject([
		{ role: "user", text: "Question: Which pot?\nAnswer: Blue" },
	]);
	expect(parse(`${[meta({}), ...lines].join("\n")}\n`)).toContainEqual(
		expect.objectContaining({ type: "failed" }),
	);
});

test("an answer stored as blocks is read", () => {
	const output = [{ type: "input_text", text: blue }];
	expect(partsOf(asked("request_user_input"), given(output))).toMatchObject([
		{ text: "Question: Which pot?\nAnswer: Blue" },
	]);
});

test("an answer block whose text is no string is counted and stops nothing", () => {
	const output = [{ type: "input_text", text: { toString: null } }];
	const lines = [
		message("typed before"),
		asked("request_user_input"),
		given(output),
		reply("said after", { id: "m" }),
	];
	expect(partsOf(...lines)).toMatchObject([
		{ text: "typed before" },
		{ text: "said after" },
	]);
	expect(parse(`${[meta({}), ...lines].join("\n")}\n`)).toContainEqual(
		expect.objectContaining({ type: "failed" }),
	);
});

const prompt = `${ROUTINE_MARKER}\nYou are running the routine.`;
const originOf = (...lines: string[]) => {
	const [record] = parse(`${[meta({}), ...lines].join("\n")}\n`).flatMap((e) =>
		e.type === "record" ? [e.record] : [],
	);
	return record?.origin;
};
const sent = (text: string, role = "user") =>
	item({ type: "message", role, content: [{ type: "input_text", text }] });
const event = (payload: object) =>
	JSON.stringify({
		timestamp: "2026-03-01T09:00:02Z",
		type: "event_msg",
		payload,
	});
const call = (name: string, extra: object = {}) =>
	item({
		type: "function_call",
		name,
		call_id: "r",
		arguments: "{}",
		...extra,
	});
const exec = (input: string) =>
	item({ type: "custom_tool_call", name: "exec", call_id: "r", input });
const fetches = call("get_pending", { namespace: "mcp__scrubjay" });

test.each([
	["a namespaced call", fetches],
	["a call by its full name", call("mcp__scrubjay__get_pending")],
	["code", exec("await tools.mcp__scrubjay__get_pending({limit: 10})")],
	[
		"code with strings and comments around it",
		exec(
			"// it's first\nconst u = 'http://x'; /* ` */\nawait tools.mcp__scrubjay__get_pending({})",
		),
	],
	[
		"a finished call",
		event({
			type: "mcp_tool_call_end",
			invocation: { server: "scrubjay", tool: "get_pending" },
		}),
	],
	[
		"a completed item",
		event({
			type: "item_completed",
			item: { type: "McpToolCall", server: "scrubjay", tool: "get_pending" },
		}),
	],
	["a copy", toolCall("mcp__scrubjay__get_pending")],
])("a routine run that fetched by %s", (_name, fetched) => {
	expect(originOf(sent(prompt), fetched)).toBe("routine");
});

test.each([
	["a developer message", sent(prompt, "developer")],
	["a skill wrapper", sent(`<skill>\n${prompt}\n</skill>`)],
])("a routine run whose prompt is %s", (_name, first) => {
	expect(originOf(first, fetches, sent("and then?"))).toBe("routine");
});

test.each([
	["nothing was fetched", [sent(`Review this:\n${prompt}`)]],
	["another tool ran", [sent(prompt), call("mcp__scrubjay__search")]],
	["a tool only shares the name", [sent(prompt), call("get_pending")]],
	["code only names it", [sent(prompt), exec("// get_pending is first")]],
	...[
		'console.log("tools.mcp__scrubjay__get_pending({})")',
		"text('await tools.mcp__scrubjay__get_pending({})')",
		"const sample = `\ntools.mcp__scrubjay__get_pending({})\n`;",
		"// await tools.mcp__scrubjay__get_pending({})",
		"/* tools.mcp__scrubjay__get_pending({})",
		'apply("say \\"tools.mcp__scrubjay__get_pending({})\\"")',
	].map((code): [string, string[]] => [
		`code only quotes the call: ${code}`,
		[sent(prompt), exec(code)],
	]),
	[
		"a reply names it",
		[sent(prompt), reply("call mcp__scrubjay__get_pending", { id: "m" })],
	],
	["the line comes later", [sent("hello"), sent(prompt), fetches]],
	["no marker was sent", [sent("What is pending?"), fetches]],
	["the assistant wrote it", [reply(prompt, { id: "m" }), fetches]],
])("the session stays the person's when %s", (_name, lines) => {
	expect(originOf(...lines)).toBe("main");
});

test("long routine-shaped text cannot stall the search", () => {
	const start = performance.now();
	originOf(
		sent(`${" ".repeat(500_000)}x\n${"\n ".repeat(200_000)}`),
		exec("tools.a__get_pending ".repeat(40_000)),
		exec(`tools.${"a__".repeat(100_000)}`),
		...['"', "'", "`", "/*", "//", '"\\'].map((open) =>
			exec(open.repeat(100_000)),
		),
	);
	expect(performance.now() - start).toBeLessThan(2000);
});
