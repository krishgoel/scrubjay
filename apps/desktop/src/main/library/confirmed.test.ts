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
function app() {
	const tables = {
		memories: [memory(1, 2), memory(2, 5)],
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
	expect(await ask("memories.forget", ref)).toEqual({
		ok: false,
		error: "That isn't in your library.",
	});
	expect([questions.length, sent.length, changes()]).toEqual([1, 1, 1]);
});

test("stored text can't dress up the question", () => {
	expect(plain("a\n\n\tb\u2028c")).toBe("a b c");
	// Direction overrides, isolates, escapes and zero-width spaces go.
	expect(plain("a\u202Eb\u2066c\u001Bd\u200Be\u0000f\u061Cg")).toBe("abcdefg");
	// Joiners are part of how Hindi and emoji are written.
	expect(plain("क्\u200Dष")).toBe("क्\u200Dष");
	expect(plain("🙂".repeat(400))).toBe(`${"🙂".repeat(300)}…`);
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
	expect(questions.at(-1)?.detail).toContain("withdraws “Invented 1”");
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
