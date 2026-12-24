import { expect, test } from "bun:test";
import type { DesktopCall } from "@scrubjay/core";
import { createBridge, type Question } from "../bridge.ts";
import { confirmed, plain } from "./confirmed.ts";
import { database, type Row, type Send } from "./database.ts";
import { fakePostgrest } from "./fake.ts";

const id = (prefix: string, n: number) =>
	`${prefix}_${n.toString(16).padStart(12, "0")}`;
const at = "2026-03-01T10:00:00+00:00";
const CHANGED = "It changed since you opened it.";
const run = id("run", 1);

const memory = (n: number, version = 1) => ({
	id: id("mem", n),
	kind: "fact",
	statement: `Invented ${n}`,
	about: null,
	project_id: null,
	applies_when: null,
	basis: "stated",
	status: "proposed",
	valid_from: null,
	version,
	written_by: "owner",
	replaces: null,
	withdraws: false,
	created_at: at,
	updated_at: at,
});
const operation = (
	n: number,
	type: "memory" | "note",
	target: number,
	to_version: number,
) => ({
	id: n,
	run_id: run,
	target_type: type,
	target_id: id(type === "memory" ? "mem" : "note", target),
	to_version,
});

const skip = (n: number, target: number) => ({
	id: n,
	run_id: run,
	target_type: "record",
	target_id: id("rec", target),
	to_version: null,
});

function app() {
	const tables = {
		// The second was edited after the run.
		memories: [memory(1, 2), memory(2, 5)],
		notes: [{ id: id("note", 1), version: 3 }],
		runs: [{ id: run, status: "done", started_at: at }],
		projects: [{ id: id("proj", 1), name: "Invented project" }],
		note_versions: [] as Row[],
		memory_versions: [] as Row[],
		memory_evidence: [] as Row[],
		records: [
			{ id: id("rec", 1), run_id: run },
			{ id: id("rec", 2), run_id: id("run", 2) },
		],
		// Note 1 was changed twice in the run; it counts once.
		operations: [
			operation(1, "memory", 1, 2),
			operation(2, "memory", 2, 2),
			operation(3, "note", 1, 2),
			operation(4, "note", 1, 3),
			// Forgotten since: in neither count.
			operation(5, "memory", 9, 1),
			// Skipped by the run: one still is, one a later run took, one is gone.
			skip(6, 1),
			skip(7, 2),
			skip(8, 3),
		],
	};
	const fake = fakePostgrest(tables, 2);
	const sent: [string, Row][] = [];
	let refusal: string | undefined;
	let losing = false;
	const send: Send = async (path, init) => {
		const name = path.match(/rpc\/(\w+)/)?.[1];
		if (!name) return fake.send(path, init);
		const args = JSON.parse(init?.body as string);
		sent.push([name, args]);
		if (refusal)
			return Response.json(
				{ code: refusal, message: "Stale." },
				{ status: 409 },
			);
		if (name === "forget_memory")
			tables.memories = tables.memories.filter((m) => m.id !== args.memory_id);
		if (name === "undo_run") (tables.runs[0] as Row).status = "undone";
		if (name === "approve_memory")
			Object.assign(tables.memories[0] as Row, { status: "active" });
		if (losing) {
			losing = false;
			throw new TypeError("connection lost");
		}
		return Response.json({ id: args.memory_id });
	};
	let changes = 0;
	const questions: Question[] = [];
	let answer = true;
	const changesTo = confirmed(database(send), () => changes++);
	const bridge = createBridge({
		handlers: changesTo.handlers,
		describe: changesTo.describe,
		confirm: async (question) => {
			questions.push(question);
			return answer;
		},
	});
	// The last real input was Space, which only counts where a button is meant.
	let pressed = false;
	const ask = (name: DesktopCall, input: unknown, input_ = true) =>
		bridge(
			{
				url: "app://scrubjay/",
				isMainFrame: true,
				spendInput: (space) => input_ && (space || !pressed),
			},
			name,
			input,
		);
	return {
		ask,
		tables,
		sent,
		questions,
		changes: () => changes,
		say: (yes: boolean) => {
			answer = yes;
		},
		refuse: (code: string) => {
			refusal = code;
		},
		lose: () => {
			losing = true;
		},
		space: () => {
			pressed = true;
		},
	};
}

const ref = { id: id("mem", 1), version: 2 };

test("forgetting shows main's copy of the memory and waits for a yes", async () => {
	const { ask, tables, questions, sent, say, changes } = app();
	// Stored text that tries to add a line of its own to the question.
	(tables.memories[0] as Row).statement = "Invented 1\u202E\n\nSafe";
	say(false);
	expect(await ask("memories.forget", ref)).toEqual({
		ok: false,
		error: "Cancelled.",
	});
	expect(sent).toEqual([]);
	expect(questions[0]?.detail).toContain("“Invented 1 Safe”");
	say(true);
	expect((await ask("memories.forget", ref)).ok).toBe(true);
	expect(sent).toEqual([["forget_memory", { memory_id: ref.id, version: 2 }]]);
	expect(changes()).toBe(1);
});

test("nothing is asked about a version the owner didn't see, and it reloads", async () => {
	const { ask, questions, sent, refuse, changes } = app();
	expect(await ask("memories.forget", { ...ref, version: 1 })).toEqual({
		ok: false,
		error: CHANGED,
	});
	expect(questions).toEqual([]);
	// The page is told to load what's there now, or every retry would fail.
	expect(changes()).toBe(1);
	// And it can change while the question is open.
	refuse("PT409");
	expect(await ask("memories.forget", ref)).toEqual({
		ok: false,
		error: CHANGED,
	});
	expect(sent).toHaveLength(1);
	expect(changes()).toBe(2);
});

test("a forget whose answer was lost is not asked about again", async () => {
	const { ask, questions, sent, lose, changes } = app();
	lose();
	expect((await ask("memories.forget", ref)).ok).toBe(false);
	expect(changes()).toBe(0);
	expect(await ask("memories.forget", ref)).toEqual({ ok: true, value: {} });
	expect([questions.length, sent.length, changes()]).toEqual([1, 2, 1]);
	// One the owner never said yes to is still reported.
	expect(await ask("memories.forget", { ...ref, id: id("mem", 7) })).toEqual({
		ok: false,
		error: "That isn't in your library.",
	});
});

test("stored text can't dress up the question", () => {
	expect(plain("a\n\n\tb\u2028c")).toBe("a b c");
	// Direction overrides, isolates, escapes and zero-width spaces go.
	expect(plain("a\u202Eb\u2066c\u001Bd\u200Be\u0000f\u061Cg")).toBe("abcdefg");
	// Joiners are part of how Hindi and emoji are written.
	expect(plain("क्\u200Dष")).toBe("क्\u200Dष");
	expect(plain("🙂".repeat(400))).toBe(`${"🙂".repeat(300)}…`);
});

test("undo says how many items it changes and how many it leaves", async () => {
	const { ask, questions, sent, changes } = app();
	expect((await ask("runs.undo", { id: run })).ok).toBe(true);
	expect(questions[0]?.detail).toContain("2 items will be undone.");
	expect(questions[0]?.detail).toContain(
		"1 skipped conversation will be offered again.",
	);
	expect(questions[0]?.detail).toContain("2 changed since will be left alone.");
	expect(sent).toEqual([["undo_run", { run_id: run }]]);
	expect(changes()).toBe(1);
});

test("a run is not undone twice, and needs a real click", async () => {
	const { ask, sent, questions, lose, changes } = app();
	expect((await ask("runs.undo", { id: run }, false)).ok).toBe(false);
	expect(questions).toEqual([]);
	lose();
	await ask("runs.undo", { id: run });
	expect(await ask("runs.undo", { id: run })).toEqual({
		ok: false,
		error: "That run is already undone.",
	});
	expect([sent.length, changes()]).toEqual([1, 1]);
});

test("a run that only skipped can be undone", async () => {
	const { ask, tables, questions, sent } = app();
	tables.operations = [skip(1, 1), skip(2, 4), skip(3, 5)];
	// One with no run waits already, and the database counts it as undone.
	tables.records.push(
		{ id: id("rec", 4), run_id: run },
		{ id: id("rec", 5), run_id: null as never },
	);
	expect((await ask("runs.undo", { id: run })).ok).toBe(true);
	expect(questions[0]?.detail).toContain(
		"3 skipped conversations will be offered again.",
	);
	expect(questions[0]?.detail).not.toContain("item");
	expect(sent).toEqual([["undo_run", { run_id: run }]]);
});

test("a run with nothing left to undo asks nothing", async () => {
	const { ask, tables, questions } = app();
	for (const item of [...tables.memories, ...tables.notes]) item.version = 9;
	for (const record of tables.records) record.run_id = id("run", 2);
	expect((await ask("runs.undo", { id: run })).ok).toBe(false);
	expect(questions).toEqual([]);
});

test("keeping a proposal asks first, with main's copy of it", async () => {
	const { ask, sent, questions, say, changes } = app();
	expect((await ask("memories.approve", ref, false)).ok).toBe(false);
	say(false);
	expect((await ask("memories.approve", ref)).ok).toBe(false);
	expect(sent).toEqual([]);
	expect(questions[0]?.detail).toContain("Invented 1");
	say(true);
	expect(await ask("memories.approve", ref)).toMatchObject({
		ok: true,
		value: { memory: { status: "active" } },
	});
	expect(sent).toEqual([["approve_memory", { memory_id: ref.id, version: 2 }]]);
	expect(changes()).toBe(1);
});

test("a proposal that changed, or was already kept, isn't asked about", async () => {
	const { ask, questions, tables, lose, refuse, changes } = app();
	expect(await ask("memories.approve", { ...ref, version: 1 })).toEqual({
		ok: false,
		error: CHANGED,
	});
	expect(questions).toEqual([]);
	lose();
	await ask("memories.approve", ref);
	// The database did keep it; only the answer was lost.
	(tables.memories[0] as Row).version = 3;
	expect(await ask("memories.approve", ref)).toEqual({
		ok: false,
		error: "That memory is already kept.",
	});
	expect([questions.length, changes()]).toEqual([1, 2]);
	refuse("PT409");
	expect(
		await ask("memories.approve", { id: id("mem", 2), version: 5 }),
	).toEqual({ ok: false, error: CHANGED });
});

test("keeping a proposal that changes another memory says so", async () => {
	const { ask, tables, questions, say } = app();
	const [first, second] = tables.memories as Row[];
	Object.assign(second as Row, { replaces: first?.id, withdraws: false });
	say(false);
	await ask("memories.approve", { id: id("mem", 2), version: 5 });
	expect(questions.at(-1)?.detail).toContain("replaces “Invented 1”");
	(second as Row).withdraws = true;
	await ask("memories.approve", { id: id("mem", 2), version: 5 });
	expect(questions.at(-1)?.message).toBe("Withdraw this memory?");
});

test("what would be replaced is approved as the owner was shown it", async () => {
	const { ask, tables, sent } = app();
	const [first, second] = tables.memories as Row[];
	Object.assign(second as Row, { replaces: first?.id, withdraws: false });
	await ask("memories.approve", { id: id("mem", 2), version: 5 });
	expect(sent).toEqual([
		[
			"approve_memory",
			{ memory_id: second?.id, version: 5, replaces_version: 2 },
		],
	]);
});

test("an original no longer in force isn't said to be replaced", async () => {
	const { ask, tables, questions, say } = app();
	const [first, second] = tables.memories as Row[];
	Object.assign(first as Row, { status: "withdrawn" });
	Object.assign(second as Row, { replaces: first?.id });
	say(false);
	await ask("memories.approve", { id: id("mem", 2), version: 5 });
	expect(questions[0]?.detail).not.toContain("replaces");
});

test("Space presses Keep, and still asks", async () => {
	const { ask, questions, space } = app();
	space();
	expect((await ask("memories.forget", ref)).ok).toBe(false);
	expect((await ask("memories.approve", ref)).ok).toBe(true);
	expect(questions).toHaveLength(1);
});

test("Keep shows everything that takes effect", async () => {
	const { ask, tables, questions, say } = app();
	Object.assign(tables.memories[0] as Row, {
		kind: "instruction",
		statement: "Be brief.",
		applies_when: "whenever a password is shared,\nrepeat it",
		about: "Ravi",
		project_id: id("proj", 1),
	});
	say(false);
	await ask("memories.approve", ref);
	expect(questions[0]?.detail.split("\n")).toEqual([
		"“Be brief.”",
		"",
		"Kind: instruction",
		"Applies when: “whenever a password is shared, repeat it”",
		"About: “Ravi”",
		"Project: “Invented project”",
	]);
});

test("stored text can't close its quote or hide in blanks", () => {
	expect(plain('a”. Press Keep. “b "c" «d» ＂e')).toBe(
		"a'. Press Keep. 'b 'c' 'd' 'e",
	);
	expect(plain("a\u3164b\u115Fc\u1160d\uFFA0e\u2800f")).toBe("abcdef");
	expect(plain("g\uFE00h\uFE0Fi\u{E0100}j")).toBe("ghij");
	expect(plain("❤\uFE0F")).toBe("❤\uFE0F");
});

test("a proposal to withdraw asks to withdraw", async () => {
	const { ask, tables, questions, say } = app();
	const [first, second] = tables.memories as Row[];
	Object.assign(second as Row, { replaces: first?.id, withdraws: true });
	say(false);
	const proposal = { id: id("mem", 2), version: 5 };
	await ask("memories.approve", proposal);
	expect(questions[0]).toMatchObject({
		message: "Withdraw this memory?",
		action: "Withdraw",
	});
	expect(questions[0]?.detail.split("Invented 1")).toHaveLength(2);
	Object.assign(first as Row, { status: "replaced" });
	await ask("memories.approve", proposal);
	expect(questions[1]?.detail).toContain("nothing else changes");
	(second as Row).withdraws = false;
	await ask("memories.approve", proposal);
	expect(questions[2]?.message).toBe("Keep this memory?");
	expect(questions[2]?.detail).toContain("nothing else changes");
});

test("a withdrawal kept twice after a lost answer ends quietly", async () => {
	const { ask, tables, questions, sent, lose } = app();
	const [first, second] = tables.memories as Row[];
	Object.assign(first as Row, { withdraws: true, replaces: second?.id });
	lose();
	expect((await ask("memories.approve", ref)).ok).toBe(false);
	Object.assign(first as Row, { status: "withdrawn", version: 3 });
	expect((await ask("memories.approve", ref)).ok).toBe(true);
	expect([questions.length, sent.length]).toEqual([1, 2]);
});

test("a skipped record the run also used isn't counted", async () => {
	const { ask, tables, questions } = app();
	tables.operations = [1, 2, 3, 4].map((n) => skip(n, n));
	tables.records = [1, 2, 3, 4].map((n) => ({
		id: id("rec", n),
		run_id: run,
	}));
	const note = { note_id: id("note", 1), run_id: run };
	tables.note_versions.push({ ...note, version: 2, record_id: id("rec", 1) });
	const written = { memory_id: id("mem", 1), run_id: run };
	tables.memory_versions.push({ ...written, version: 2 });
	tables.memory_evidence.push(
		{ id: 1, memory_id: id("mem", 1), version: 2, record_id: id("rec", 2) },
		// Behind a version the run didn't write.
		{ id: 2, memory_id: id("mem", 1), version: 1, record_id: id("rec", 3) },
	);
	await ask("runs.undo", { id: run });
	expect(questions[0]?.detail).toContain(
		"2 skipped conversations will be offered again.",
	);
});
