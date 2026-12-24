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
			"4\tchats: conversation",
			"4\tmessage parts: user",
			"3\tmessage parts: assistant",
			"2\tchats with no text",
			"1\tunrecognised types",
			"1\tchats with no message times",
			"1\tchat ids that repeat",
			"2\tmessage ids that repeat",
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
