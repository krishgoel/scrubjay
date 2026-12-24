import { afterAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildZip } from "./testing/zip.ts";

const directory = mkdtempSync(join(tmpdir(), "dry-run-test-"));
afterAll(() => rmSync(directory, { recursive: true }));

let files = 0;
function zip(name: string, data: unknown, at = directory) {
	const path = join(at, `secret-${files++}.zip`);
	writeFileSync(path, buildZip([{ name, data: JSON.stringify(data) }]));
	return path;
}
function run(...paths: string[]) {
	const done = Bun.spawnSync([
		process.execPath,
		join(import.meta.dir, "dry-run.ts"),
		...paths,
	]);
	const out = done.stdout.toString() + done.stderr.toString();
	expect(out).not.toContain("secret");
	return { code: done.exitCode, lines: out.trim().split("\n") };
}

const T = 1772614800; // 2026-03-04
const node = (
	id: string,
	parent: string | null,
	role: string,
	text: string,
	at: number | null = T,
) => ({
	parent,
	message: {
		id,
		author: { role },
		create_time: at,
		content: { content_type: "text", parts: [text] },
	},
});
const gpt = (id: string, mapping: object, extra: object = {}) => ({
	conversation_id: id,
	title: "secret title",
	current_node: "b",
	mapping,
	...extra,
});
const pair = (prefix: string, at: number | null = T) => ({
	a: node(`${prefix}1`, null, "user", "secret question", at),
	b: node(`${prefix}2`, "a", "assistant", "secret answer", at),
});

test("counts an export by kind, role, date and reason, naming nothing", () => {
	const path = zip("conversations.json", [
		gpt("secret-1", pair("secret-m")),
		gpt("secret-1", pair("secret-m", T + 86_400)),
		gpt("secret-2", pair("secret-n", null), { create_time: T }),
		gpt("secret-3", { a: { parent: null } }),
		gpt("secret-4", {
			b: node("x", null, "user", "secret", T),
			c: node("y", null, "secret-role", "secret"),
		}),
		gpt("secret-5", {
			b: {
				parent: null,
				message: {
					author: { role: "user" },
					create_time: T,
					content: { content_type: "secret-type" },
				},
			},
		}),
		{ mapping: "secret junk" },
	]);
	const { code, lines } = run(path);
	expect(code).toBe(0);
	expect(lines).toEqual(
		expect.arrayContaining([
			"export: chatgpt",
			"3\tchats: conversation",
			"4\tmessage parts: user",
			"3\tmessage parts: assistant",
			"2\tchats with no text",
			"1\tunrecognised types",
			"1\tchats with no message times",
			"1\tchat ids that repeat",
			"0\tmessage ids repeated within one chat (a problem)",
			"0\tmessage ids found in more than one chat (not a problem)",
			"2\tskipped:thread-without-messages",
			"0\tbroken-branch:all-imported",
			"1\tfailed: mapping: custom",
			"earliest: 2026-03-04",
			"latest: 2026-03-05",
		]),
	);
});

test("two exports say how many ids they share", () => {
	const first = zip("conversations.json", [
		gpt("same", pair("kept")),
		gpt("gone", pair("old")),
	]);
	const second = zip("conversations.json", [
		gpt("same", pair("kept")),
		gpt("new", pair("fresh")),
		gpt("newer", pair("later")),
	]);
	const { lines } = run(first, second);
	expect(lines).toEqual(
		expect.arrayContaining([
			"shared by both exports:",
			"1\tchat ids, of 2 and 3",
			"2\tmessage ids, of 4 and 6",
		]),
	);
});

test("ids made up for missing ones are counted apart", () => {
	const chats = [{ chat_messages: [{ sender: "human", text: "secret" }] }];
	const path = zip("conversations.json", [
		{ ...chats[0], uuid: "c", created_at: "2026-03-04T09:00:00Z" },
	]);
	expect(run(path).lines).toEqual(
		expect.arrayContaining(["export: claude", "1\tmessage ids made up"]),
	);
});

test("reads a Grok export, and a folder holding a split export", () => {
	const grok = zip("prod-grok-backend.json", {
		conversations: [
			{
				conversation: { id: "c" },
				responses: [
					{
						response: {
							_id: "r",
							sender: "human",
							message: "secret",
							create_time: T,
						},
					},
				],
			},
		],
	});
	expect(run(grok).lines).toEqual(
		expect.arrayContaining(["export: grok", "1\tmessage parts: user"]),
	);
	const folder = join(directory, "secret-folder");
	mkdirSync(folder);
	const chat = (uuid: string) => [
		{
			uuid,
			chat_messages: [
				{
					uuid: `${uuid}m`,
					sender: "human",
					text: "secret",
					created_at: "2026-03-04T09:00:00Z",
				},
			],
		},
	];
	zip("conversations.json", chat("one"), folder);
	zip("conversations.json", chat("two"), folder);
	expect(run(folder).lines).toEqual(
		expect.arrayContaining(["export: claude", "2\tchats: conversation"]),
	);
});

test("what cannot be read is said without its name, and nothing is written", () => {
	const notZip = join(directory, "secret-not.zip");
	writeFileSync(notZip, "secret");
	const other = zip("secret.txt", "secret");
	const before = readdirSync(directory);
	for (const path of [notZip, other, join(directory, "secret-missing")])
		expect(run(path).code).toBe(1);
	expect(run().code).toBe(1);
	const good = zip("conversations.json", [gpt("c", pair("m"))]);
	before.push(good.slice(directory.length + 1));
	expect(run(good, other).code).toBe(1);
	expect(run(good, good, good).code).toBe(1);
	expect(readdirSync(directory).sort()).toEqual(before.sort());
});

const claudeChat = (
	uuid: string | undefined,
	id: string | undefined,
	day = 4,
) => ({
	uuid,
	created_at: `2026-03-0${day}T09:00:00Z`,
	chat_messages: [
		{
			uuid: id,
			sender: "human",
			created_at: `2026-03-0${day}T09:00:00Z`,
			content: [{ type: "text", text: "secret" }, { type: "secret-block" }],
		},
	],
});

test("a type name from the file is never printed", () => {
	const claude = zip("conversations.json", [claudeChat("c", "m")]);
	const gptPart = zip("conversations.json", [
		gpt(
			"c",
			{
				b: {
					parent: null,
					message: {
						id: "m",
						author: { role: "user" },
						content: {
							content_type: "text",
							parts: ["hi", { content_type: "secret-part" }],
						},
					},
				},
			},
			{ create_time: T },
		),
	]);
	for (const path of [claude, gptPart])
		expect(run(path).lines).toContain("1\tunrecognised types");
});

// Each date is the only one of its kind that reaches that far.
test.each([
	["the chat's own start and end", [1, 9], [5], "01", "09"],
	["its message times", [5, 6], [8, 2], "02", "08"],
])("dates come from %s", (_, [created, updated], said, earliest, latest) => {
	const at = (day = 0) => `2026-03-0${day}T09:00:00Z`;
	const path = zip("conversations.json", [
		{
			uuid: "c",
			created_at: at(created),
			updated_at: at(updated),
			chat_messages: said.map((day) => ({
				uuid: `m${day}`,
				sender: "human",
				created_at: at(day),
				content: [{ type: "text", text: "secret" }],
			})),
		},
	]);
	expect(run(path).lines).toEqual(
		expect.arrayContaining([
			`earliest: 2026-03-${earliest}`,
			`latest: 2026-03-${latest}`,
		]),
	);
});

test("an id in two chats is told apart from one repeated in a chat", () => {
	const path = zip("conversations.json", [
		claudeChat("a", "same"),
		claudeChat("b", "same"),
	]);
	expect(run(path).lines).toEqual(
		expect.arrayContaining([
			"0\tmessage ids repeated within one chat (a problem)",
			"1\tmessage ids found in more than one chat (not a problem)",
		]),
	);
});

test("made-up ids are counted, and the shared counts say so", () => {
	const made = zip("conversations.json", [claudeChat(undefined, undefined)]);
	const { lines } = run(made, made);
	expect(lines).toEqual(
		expect.arrayContaining([
			"1\tchat ids made up",
			"1\tmessage ids made up",
			"1\tchat ids, of 1 and 1 (some ids are made up: proves nothing)",
			"1\tmessage ids, of 1 and 1 (some ids are made up: proves nothing)",
		]),
	);
	const noId = zip("conversations.json", [
		gpt("c", { b: node("", null, "user", "secret") }),
	]);
	expect(run(noId).lines).toContain("1\tmessage ids made up");
});

test("a folder's ZIPs are read in any case, and what is skipped is said", () => {
	const folder = join(directory, "secret-mixed");
	mkdirSync(folder);
	mkdirSync(join(folder, "secret-inner"));
	writeFileSync(
		join(folder, "a.ZIP"),
		buildZip([{ name: "conversations.json", data: "[]" }]),
	);
	writeFileSync(
		join(folder, "B.zip"),
		buildZip([
			{
				name: "conversations.json",
				data: JSON.stringify([claudeChat("c", "m")]),
			},
		]),
	);
	writeFileSync(join(folder, "secret.txt"), "secret");
	const { lines } = run(folder);
	expect(lines).toEqual(
		expect.arrayContaining([
			"export: claude",
			"ZIP files read: 2",
			"folders inside were not read",
			"1\tchats: conversation",
		]),
	);
});

test("an unzipped export, and a damaged file, are said to be that", () => {
	const folder = join(directory, "secret-unzipped");
	mkdirSync(folder);
	writeFileSync(join(folder, "conversations.json"), "[]");
	for (const path of [folder, join(folder, "conversations.json")])
		expect(run(path).lines).toEqual([
			"That export is already unzipped. Give the ZIP, or a folder of ZIPs.",
		]);
	const damaged = join(directory, "secret-damaged.zip");
	writeFileSync(
		damaged,
		buildZip([{ name: "conversations.json", data: "[{secret" }]),
	);
	expect(run(damaged).lines).toEqual([
		"The conversations file in that export is damaged.",
	]);
});

test("made-up ids in the second export alone still spoil the comparison", () => {
	const good = zip("conversations.json", [claudeChat("c", "m")]);
	const made = zip("conversations.json", [claudeChat(undefined, "m")]);
	expect(run(good, made).lines).toContain(
		"1\tmessage ids, of 1 and 1 (some ids are made up: proves nothing)",
	);
});

test("a folder named like a ZIP is a folder, and blank text is no text", () => {
	const folder = join(directory, "secret-named");
	mkdirSync(join(folder, "secret.zip"), { recursive: true });
	zip(
		"conversations.json",
		[gpt("c", { b: node("m", null, "user", "  \n ") })],
		folder,
	);
	const { lines } = run(folder);
	expect(lines).toEqual(
		expect.arrayContaining([
			"ZIP files read: 1",
			"folders inside were not read",
			"1\tchats with no text",
		]),
	);
});

test("the dry run also says when a ZIP holds nothing to import", () => {
	const folder = join(directory, "secret-stray");
	mkdirSync(folder);
	zip("conversations.json", [claudeChat("c", "m")], folder);
	zip("secret-notes.txt", "secret", folder);
	expect(run(folder).lines).toContain(
		"1\tfailed: One of the ZIPs holds nothing that can be imported.",
	);
});
