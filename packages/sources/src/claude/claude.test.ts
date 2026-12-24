import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceEvent } from "@scrubjay/core";
import { buildZip } from "../testing/zip.ts";
import { listZip } from "../zip.ts";
import v1 from "./fixtures/v1.json";
import v2 from "./fixtures/v2.json";
import { claude } from "./index.ts";

const directory = mkdtempSync(join(tmpdir(), "claude-test-"));
afterAll(() => rmSync(directory, { recursive: true }));

let files = 0;
/** One ZIP per argument, as a split export arrives. */
function parse(...contents: unknown[]) {
	const entries = contents.flatMap((value) => {
		const path = join(directory, `${files++}.zip`);
		const data = typeof value === "string" ? value : JSON.stringify(value);
		writeFileSync(path, buildZip([{ name: "conversations.json", data }]));
		return listZip(path);
	});
	return [...(claude.parse(entries) as Iterable<SourceEvent>)];
}
const records = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "record" ? [event.record] : []));
const parts = (events: SourceEvent[]) =>
	records(events).flatMap((r) => r.parts);

test("keeps what was said, pasted and written, in time order", () => {
	const events = parse(v2);
	expect(parts(events).map((p) => [p.externalId, p.role, p.text])).toEqual([
		["m1", "user", "When do I plant beans?\n[file: bed.jpg]"],
		["m1:attachment:0", "user", "[attachment: notes.txt]\nSoil is warm."],
		["m2", "assistant", "Plant after the last frost.\nRow one: beans."],
		["m3", "user", "And peas?"],
	]);
	expect(events.flatMap((e) => (e.type === "unknown" ? [e.what] : []))).toEqual(
		[
			"skipped:reasoning",
			"skipped:injected-context",
			"skipped:tool-call",
			"skipped:tool-result",
			"block:hologram",
		],
	);
	expect(JSON.stringify(events)).not.toContain("private");
	expect(records(events)[0]).toMatchObject({
		externalId: "c-new",
		title: "When do I plant beans?",
		url: "https://claude.ai/chat/c-new",
	});
});

test("reads every ZIP of a split export, including the older shape", () => {
	expect(records(parse(v1, v2)).map((r) => r.externalId)).toEqual([
		"c-old",
		"c-new",
	]);
});

test("three added messages make exactly three new ids", () => {
	const [chat] = v2;
	const more = ["n1", "n2", "n3"].map((uuid) => ({
		uuid,
		sender: "human",
		text: "More.",
		created_at: "2026-03-08T09:00:00Z",
	}));
	const ids = (events: SourceEvent[]) => parts(events).map((p) => p.externalId);
	const before = ids(parse([chat]));
	expect(
		ids(
			parse([
				{ ...chat, chat_messages: [...(chat?.chat_messages ?? []), ...more] },
			]),
		),
	).toEqual([...before, "n1", "n2", "n3"]);
});

test("a bad chat or message fails alone, without quoting it", () => {
	const [chat] = v1;
	const events = parse("{secret words", [
		{ uuid: "bad", name: "secret words", chat_messages: "secret words" },
		{
			...chat,
			chat_messages: [
				{ uuid: "x", sender: "secret words", created_at: "secret words" },
				...(chat?.chat_messages ?? []),
			],
		},
	]);
	const failures = events.filter((event) => event.type === "failed");
	expect(failures).toHaveLength(3);
	expect(JSON.stringify(failures)).not.toContain("secret");
	expect(parts(events).map((p) => p.externalId)).toEqual(["o1", "o2"]);
});

test("huge messages and pastes are split, and an empty paste keeps its name", () => {
	// Random, so the archive is not refused as compressed suspiciously well.
	const long = randomBytes(500_001).toString("hex");
	const [chat] = v1;
	const events = parse([
		{
			...chat,
			chat_messages: [
				{
					uuid: "big",
					sender: "human",
					text: long,
					created_at: "2025-01-02T11:00:00Z",
					attachments: [
						{ file_name: "empty.txt", extracted_content: "" },
						{ file_name: "long.txt", extracted_content: long },
					],
					files: [{ file_name: "empty.txt" }, { file_name: "long.txt" }],
				},
			],
		},
	]);
	expect(parts(events).map((p) => p.externalId)).toEqual([
		"big",
		"big:1",
		"big:attachment:1",
		"big:attachment:1:1",
	]);
	expect(parts(events)[1]?.text).toEndWith("[file: empty.txt]");
});

test("is told apart from a ChatGPT export", () => {
	expect(claude.detect(["conversations.json"])).toBe(true);
	expect(claude.detect(["conversations.json", "users.json"])).toBe(true);
	expect(claude.detect(["conversations.json", "chat.html"])).toBe(false);
});
