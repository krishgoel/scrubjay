import { describe, expect, test } from "bun:test";
import { describeReport } from "./source.ts";
import { tools } from "./tools.ts";

const memoryId = "mem_00000000000a";
const evidence = [
	{ record_id: "rec_00000000000a", part_id: "part_1", quote: "Tea, please." },
];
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
	["revise_memory", { ...revise, action: "replace" }, false],
	["revise_memory", { ...revise, action: "replace", statement: "T." }, true],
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
	[
		"submit_run",
		{
			...run,
			operations: [{ ...change, action: "replace", statement: "T." }],
		},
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

test("an import report reads as one sentence", () => {
	const report = {
		read: 1204,
		added: 3,
		updated: 41,
		unchanged: 1160,
		failed: 0,
		unknown: { audio: 7, canvas: 1 },
	};
	expect(describeReport(report)).toBe(
		"1,204 chats read, 3 new, 41 updated, 0 failed, 2 unknown message types.",
	);
});
