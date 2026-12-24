import { expect, test } from "bun:test";
import type { ImportedRecord, SourceEvent } from "@scrubjay/core";
import { isoTime, noteEvent } from "./events.ts";
import { gaps } from "./files.ts";
import { matchChats } from "./littlebird/match.ts";
import { entry } from "./testing/entries.ts";

test("a nested time is unwrapped once, never to the bottom", () => {
	let date: unknown = "2026-03-04T09:00:00Z";
	let list: unknown = 1;
	for (let depth = 0; depth < 100_000; depth++) {
		date = { $date: date };
		list = [list];
	}
	expect(isoTime({ $date: 0 })).toBe("1970-01-01T00:00:00.000Z");
	expect(isoTime({ $date: { $numberLong: "0" } })).toBe(
		"1970-01-01T00:00:00.000Z",
	);
	expect(isoTime(date)).toBeUndefined();
	expect(isoTime({ $date: { $numberLong: list } })).toBeUndefined();
});

test("unclosed file placeholders do not freeze matching", () => {
	const chat = (externalId: string): ImportedRecord => ({
		externalId,
		kind: "conversation",
		origin: "main",
		title: "",
		participants: [],
		startedAt: "2026-03-04T09:00:00Z",
		parts: [
			{
				externalId: "p",
				role: "user",
				saidAt: "2026-03-04T09:00:00Z",
				text: "[file: ".repeat(30_000),
			},
		],
	});
	const start = performance.now();
	expect(matchChats([chat("a")], [chat("b")]).size).toBe(1);
	expect(performance.now() - start).toBeLessThan(2000);
}, 60_000);

test("a note is cleaned of what Postgres refuses", () => {
	const event = noteEvent({
		externalId: "n",
		kind: "note",
		title: "t",
		body: "a\0b \ud83d",
		writtenAt: "2026-03-04T09:00:00Z",
	} as Parameters<typeof noteEvent>[0]) as Extract<
		SourceEvent,
		{ type: "note" }
	>;
	expect(JSON.stringify(event)).toContain("ab \ufffd");
});

test("very many numbered files are checked without overflowing", () => {
	const files = Array.from({ length: 500_000 }, (_, n) =>
		entry(`conversations-${n + 1}.json`, []),
	);
	expect([...gaps(files)]).toHaveLength(1);
}, 60_000);
