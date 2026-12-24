import { describe, expect, test } from "bun:test";
import { importedRecord } from "./records.ts";
import { describeReport } from "./source.ts";
import { tools } from "./tools.ts";

const memoryId = "mem_00000000000a";
const evidence = [
	{ record_id: "rec_00000000000a", part_id: "part_1", quote: "Tea, please." },
];
const quoting = (quote: string) => [{ ...evidence[0], quote }];
const replace = { action: "replace", statement: "T.", basis: "stated" };
const remember = { statement: "Likes tea.", kind: "preference" };
const revise = { id: memoryId, version: 1 };
const note = { kind: "note", title: "Tea", body: "" };
const run = { run_id: "run_00000000000a", done: true };
const op = { op: "remember", ...remember, basis: "stated" };
const change = { op: "revise_memory", ...revise };

type Case = [keyof typeof tools, object, accepted: boolean];
const cases: Case[] = [
	["remember", { ...remember, basis: "stated" }, true],
	["remember", { ...remember, basis: "observed" }, false],
	["remember", { ...remember, basis: "inferred" }, false],
	["remember", { ...remember, basis: "inferred", evidence }, true],
	["remember", { ...remember, basis: "stated", owner_id: "x" }, false],
	[
		"remember",
		{ ...remember, basis: "observed", evidence: quoting("  Tea.    ") },
		false,
	],
	[
		"remember",
		{
			...remember,
			basis: "observed",
			evidence: [{ ...evidence[0], part_id: `part_${"1".repeat(16)}` }],
		},
		false,
	],
	["revise_memory", { ...revise, action: "replace", basis: "stated" }, false],
	["revise_memory", { ...revise, ...replace }, true],
	["revise_memory", { ...revise, ...replace, basis: undefined }, false],
	["revise_memory", { ...revise, ...replace, basis: "observed" }, false],
	["revise_memory", { ...revise, ...replace, basis: "inferred" }, false],
	[
		"revise_memory",
		{ ...revise, ...replace, basis: "inferred", evidence },
		true,
	],
	["revise_memory", { ...revise, action: "withdraw", basis: "stated" }, false],
	["revise_memory", { ...revise, action: "restore" }, false],
	["revise_memory", { ...revise, action: "restore", to_version: 1 }, true],
	["revise_memory", { ...revise, action: "withdraw", to_version: 1 }, false],
	["revise_memory", { ...revise, action: "withdraw", statement: "T." }, false],
	["write_note", note, true],
	["write_note", { ...note, id: "note_00000000000a" }, false],
	["write_note", { ...note, version: 1 }, false],
	["write_note", { ...note, kind: "summary" }, false],
	["write_note", { ...note, kind: "daily" }, false],
	["write_note", { ...note, day: "2026-03-01" }, false],
	["submit_run", { ...run, operations: [{ ...op, evidence }] }, true],
	["submit_run", { ...run, operations: [op] }, false],
	[
		"submit_run",
		{ ...run, operations: [{ ...change, action: "support" }] },
		false,
	],
	["submit_run", { ...run, operations: [{ ...change, ...replace }] }, false],
	[
		"submit_run",
		{ ...run, operations: [{ ...change, ...replace, evidence }] },
		true,
	],
	[
		"submit_run",
		{
			...run,
			operations: [{ ...change, ...replace, basis: undefined, evidence }],
		},
		false,
	],
	[
		"submit_run",
		{ ...run, operations: [{ ...change, action: "restore" }] },
		false,
	],
	[
		"submit_run",
		{ ...run, operations: [{ ...change, action: "withdraw" }] },
		true,
	],
];

describe("tool inputs", () => {
	test.each(cases)("%s %j accepted: %p", (name, input, accepted) => {
		expect(tools[name].input.safeParse(input).success).toBe(accepted);
	});
});

const links: [url: string, accepted: boolean][] = [
	["https://example.com/chat/1", true],
	["javascript:alert(1)", false],
	["file:///etc/hosts", false],
];

test.each(links)("a link to %s is accepted: %p", (url, accepted) => {
	const imported = {
		externalId: "1",
		kind: "conversation",
		title: "Tea",
		url,
		startedAt: "2026-03-01T09:00:00Z",
		parts: [],
	};
	const result = {
		id: "rec_00000000000a",
		type: "conversation",
		title: "Tea",
		date: "2026-03-01",
		passage: "",
		url,
	};
	expect(importedRecord.safeParse(imported).success).toBe(accepted);
	expect(tools.search.output.safeParse({ results: [result] }).success).toBe(
		accepted,
	);
});

test("an import report reads as one sentence", () => {
	const report = {
		read: 1204,
		added: 3,
		updated: 41,
		unchanged: 1160,
		failed: 0,
		notes: 0,
		unknown: { audio: 7, canvas: 1 },
	};
	expect(describeReport(report)).toBe(
		"1,204 chats read, 3 new, 41 updated, 0 failed, 2 unknown message types.",
	);
});
