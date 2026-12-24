import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildZip } from "../testing/zip.ts";

const directory = mkdtempSync(join(tmpdir(), "report-test-"));
afterAll(() => rmSync(directory, { recursive: true }));

const run = (path: string) => {
	const done = Bun.spawnSync([
		process.execPath,
		join(import.meta.dir, "report.ts"),
		path,
	]);
	return {
		code: done.exitCode,
		out: done.stdout.toString() + done.stderr.toString(),
	};
};

const say = (parent: string | null, text: string, type = "text") => ({
	parent,
	message: {
		author: { role: "user" },
		create_time: 1772614800,
		content: { content_type: type, parts: [text] },
	},
});

test("prints counts, and nothing from the file", () => {
	const chats = [
		{
			conversation_id: "secret-id",
			title: "secret title",
			current_node: "b",
			mapping: { a: say("gone", "secret one"), b: say("lost", "secret two") },
		},
		{ mapping: { c: say(null, "secret three", "secret-type") } },
		{ mapping: "secret junk" },
	];
	const path = join(directory, "secret-name.zip");
	writeFileSync(
		path,
		buildZip([{ name: "conversations.json", data: JSON.stringify(chats) }]),
	);
	const { code, out } = run(path);
	expect(code).toBe(0);
	expect(out).not.toContain("secret");
	expect(out.split("\n")).toEqual(
		expect.arrayContaining([
			"1\tchats",
			"2\tmessages",
			"1\tbroken-branch:all-imported",
			"1\tunrecognised types",
			"1\tskipped:thread-without-messages",
			"1\tfailed: mapping: custom",
		]),
	);
});

test("an unreadable file is reported without its name or contents", () => {
	const path = join(directory, "secret.zip");
	writeFileSync(path, "secret, not a ZIP");
	const { code, out } = run(path);
	expect(code).toBe(1);
	expect(out).not.toContain("secret");
});

test("a chat that needed no fallback still shows the zero", () => {
	const path = join(directory, "empty.zip");
	writeFileSync(path, buildZip([{ name: "conversations.json", data: "[]" }]));
	expect(run(path).out).toContain("0\tbroken-branch:all-imported");
});
