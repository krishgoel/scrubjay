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
import { chatgpt } from "./index.ts";

const directory = mkdtempSync(join(tmpdir(), "chatgpt-test-"));
afterAll(() => rmSync(directory, { recursive: true }));

let files = 0;
function parse(contents: Record<string, unknown>) {
	const path = join(directory, `${files++}.zip`);
	const entries = Object.entries(contents).map(([name, value]) => ({
		name,
		data: typeof value === "string" ? value : JSON.stringify(value),
	}));
	writeFileSync(path, buildZip(entries));
	return [...(chatgpt.parse(listZip(path)) as Iterable<SourceEvent>)];
}
const records = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "record" ? [event.record] : []));
const texts = (events: SourceEvent[]) =>
	records(events).flatMap((r) => r.parts.map((p) => [p.role, p.text]));
const skipped = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "unknown" ? [event.what] : []));

test("follows the current branch and keeps only what was said", () => {
	const events = parse({ "conversations.json": v1 });
	expect(texts(events)).toEqual([
		["user", "How deep do I sow beans?"],
		["assistant", "About 5 cm. Ask Ada Fern."],
	]);
	expect(skipped(events)).toContain("skipped:custom-instructions");
	expect(records(events)[0]).toMatchObject({
		externalId: "c-beans",
		title: "Beans",
		url: "https://chatgpt.com/c/c-beans",
		startedAt: "2026-03-04T09:00:00.000Z",
		projectHint: { externalId: "g-p-allotment" },
	});
});

test("reads numbered parts, voice, canvases and trees without children", () => {
	const events = parse({
		"conversations-001.json": v2,
		"conversations-000.json": v1,
	});
	expect(records(events).map((r) => r.externalId)).toEqual([
		"c-beans",
		"c-leaf",
	]);
	expect(texts(events).slice(2)).toEqual([
		["user", "[image]\nWhat is this leaf?"],
		["assistant", "Row one: beans."],
	]);
	expect(records(events)[1]?.projectHint).toBeUndefined();
	expect(skipped(events)).toContain("content:hologram");
});

test("three added messages make exactly three new ids", () => {
	const [chat] = structuredClone(v1) as unknown as [
		{ mapping: Record<string, object>; current_node: string },
	];
	const ids = (events: SourceEvent[]) =>
		records(events).flatMap((r) => r.parts.map((p) => p.externalId));
	const before = ids(parse({ "conversations.json": [chat] }));
	for (const id of ["n1", "n2", "n3"]) {
		chat.mapping[id] = {
			parent: chat.current_node,
			message: {
				id,
				author: { role: "user" },
				content: { content_type: "text", parts: ["More."] },
			},
		};
		chat.current_node = id;
	}
	const after = ids(parse({ "conversations.json": [chat] }));
	expect(after.filter((id) => !before.includes(id))).toEqual([
		"n1",
		"n2",
		"n3",
	]);
	expect(after).toHaveLength(before.length + 3);
});

const said = (parent: string | null, text: string) => ({
	parent,
	message: {
		author: { role: "user" },
		content: { content_type: "text", parts: [text] },
	},
});
const chat = (mapping: object, extra: object = {}) => ({
	id: "c",
	create_time: 1,
	current_node: "b",
	mapping,
	...extra,
});

test("survives a cycle and names that exist on every object", () => {
	const looped = chat({ a: said("b", "one"), b: said("a", "two") });
	const odd = chat({ b: said("constructor", "only") }, { id: "d" });
	expect(texts(parse({ "conversations.json": [looped, odd] }))).toEqual([
		["user", "one"],
		["user", "two"],
		["user", "only"],
	]);
});

test("a bad conversation or file fails without quoting it", () => {
	const events = parse({
		"conversations-000.json": "{secret words",
		"conversations-001.json": [
			{},
			{ id: "bad", title: "secret words", mapping: "secret words" },
			chat({ b: { parent: null, message: { author: "secret words" } } }),
			...v1,
		],
	});
	const failures = events.filter((event) => event.type === "failed");
	expect(failures).toHaveLength(4);
	expect(JSON.stringify(failures)).not.toContain("secret");
	expect(records(events).map((r) => r.externalId)).toEqual(["c-beans"]);
});

test("a chain deeper than any real chat is refused", () => {
	const mapping: Record<string, object> = {};
	for (let at = 0; at <= 100_000; at++)
		mapping[`n${at}`] = { parent: at ? `n${at - 1}` : null };
	const events = parse({
		"conversations.json": [chat(mapping, { current_node: "n100000" })],
	});
	expect(events).toEqual([
		{ type: "failed", externalId: "c", reason: "conversation is too deep" },
	]);
});

test("a huge message is split, and unfinished markers cost nothing", () => {
	// Random, so the archive is not refused as compressed suspiciously well.
	const long = `${randomBytes(500_000).toString("hex").slice(1)}tail`;
	const markers = "\ue200".repeat(200_000);
	const events = parse({
		"conversations.json": [
			chat({
				a: said(null, long),
				b: {
					...said("a", "x"),
					message: {
						author: { role: "assistant" },
						content: { content_type: "text", parts: [`${markers}end`] },
					},
				},
			}),
		],
	});
	expect(texts(events).map(([, text]) => text?.length)).toEqual([
		1_000_000, 3, 3,
	]);
}, 2000);

test("skipped entries are reported", () => {
	const events = parse({ "conversations.json": v1, "..": "x" });
	expect(events).toContainEqual({
		type: "failed",
		reason: "ZIP entry skipped: unsafe name",
	});
});

test("an export with no conversations says so", () => {
	expect(parse({ "user.json": {} }).map((event) => event.type)).toEqual([
		"unknown",
		"failed",
	]);
});

test("is told apart from other exports", () => {
	expect(chatgpt.detect(["chat.html", "conversations.json"])).toBe(true);
	expect(chatgpt.detect(["conversations-000.json"])).toBe(true);
	// Claude's split export is a lone conversations.json.
	expect(chatgpt.detect(["conversations.json"])).toBe(false);
});
