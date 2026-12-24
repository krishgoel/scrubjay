import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceEvent } from "@scrubjay/core";
import { buildZip } from "../testing/zip.ts";
import { listZip } from "../zip.ts";
import v1 from "./fixtures/v1.json";
import { grok } from "./index.ts";

const directory = mkdtempSync(join(tmpdir(), "grok-test-"));
afterAll(() => rmSync(directory, { recursive: true }));

let files = 0;
function parse(value: unknown) {
	const path = join(directory, `${files++}.zip`);
	const data = typeof value === "string" ? value : JSON.stringify(value);
	const name = "ttl/30d/export_data/x/prod-grok-backend.json";
	writeFileSync(path, buildZip([{ name, data }]));
	return [...(grok.parse(listZip(path)) as Iterable<SourceEvent>)];
}
const records = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "record" ? [event.record] : []));
const parts = (events: SourceEvent[]) =>
	records(events).flatMap((r) => r.parts);
const counted = (events: SourceEvent[]) =>
	events.flatMap((event) => (event.type === "unknown" ? [event.what] : []));

test("keeps what was said, in time order, without markup or reasoning", () => {
	const events = parse(v1);
	expect(parts(events).map((p) => [p.externalId, p.role, p.text])).toEqual([
		["r1", "user", "How often do I check a hive?\n[attachment]"],
		["r2", "assistant", "Every week in spring."],
	]);
	expect(parts(events)[0]?.saidAt).toBe("2026-03-08T09:00:00.000Z");
	expect(records(events)[0]).toMatchObject({
		externalId: "g-hives",
		title: "Hives",
		url: "https://grok.com/c/g-hives",
	});
	expect(counted(events).sort()).toEqual([
		"role:narrator",
		"skipped:card",
		"skipped:message-without-text",
		"skipped:reasoning",
		"skipped:thread-without-messages",
	]);
	expect(JSON.stringify(events)).not.toContain("private");
});

const human = (id: string, message: string, at: unknown = 1_772_960_500) => ({
	response: { _id: id, sender: "human", create_time: at, message },
});
const chat = (...responses: object[]) => ({
	conversation: { id: "c", create_time: "2026-03-08T09:00:00Z" },
	responses,
});

test("three added messages make exactly three new ids", () => {
	const [first] = v1.conversations;
	const more = ["n1", "n2", "n3"].map((id) => human(id, "More."));
	const ids = (events: SourceEvent[]) => parts(events).map((p) => p.externalId);
	const before = ids(parse({ conversations: [first] }));
	const longer = {
		...first,
		responses: [...(first?.responses ?? []), ...more],
	};
	expect(ids(parse({ conversations: [longer] }))).toEqual([
		...before,
		"n1",
		"n2",
		"n3",
	]);
});

test("a bad chat or message fails alone, without quoting it", () => {
	const events = parse({
		conversations: [
			{ conversation: "secret words" },
			chat(
				{ response: { _id: "x", sender: "human", message: 7 } },
				human("late", "no time", "secret words"),
				human("ok", "Kept."),
			),
		],
	});
	const failures = events.filter((event) => event.type === "failed");
	expect(failures).toHaveLength(2);
	expect(JSON.stringify(failures)).not.toContain("secret");
	expect(parts(events).map((p) => [p.externalId, p.saidAt])).toEqual([
		["late", undefined],
		["ok", "2026-03-08T09:01:40.000Z"],
	]);
});

test("a huge message is split, and unfinished markup costs nothing", () => {
	const long = randomBytes(500_000).toString("hex");
	const events = parse({
		conversations: [
			chat(
				human("big", `${long}tail`),
				human("tags", `${"<grok:render".repeat(100_000)}end`),
			),
		],
	});
	expect(parts(events).map((p) => p.externalId)).toEqual([
		"big",
		"big:1",
		"tags",
		"tags:1",
	]);
}, 2000);

test("an unreadable export says so", () => {
	for (const bad of ["{secret", { conversations: "secret" }])
		expect(parse(bad)).toEqual([
			{ type: "failed", reason: expect.not.stringContaining("secret") },
		]);
	expect(grok.detect(["prod-grok-backend.json"])).toBe(true);
	expect(grok.detect(["conversations.json"])).toBe(false);
});
