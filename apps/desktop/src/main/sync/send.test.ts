import { expect, test } from "bun:test";
import { type ImportedRecord, importedRecord } from "@scrubjay/core";
import { type Library, Rejected, TooSlow } from "../library/database.ts";
import { AccountChanged, type Memory, send, memory as shape } from "./send.ts";
import { fakeDatabase } from "./testing/database.ts";

const at = "2026-03-01T09:00:00Z";
const part = (n: number, text = `words ${n}`) => ({
	externalId: `p${n}`,
	role: "user" as "user" | "assistant",
	text,
});
const many = (count: number, from = 0) =>
	Array.from({ length: count }, (_, n) => part(from + n));
const record = (
	id: string,
	parts = many(2),
	extra: Partial<ImportedRecord> = {},
) =>
	importedRecord.parse({
		externalId: id,
		kind: "conversation",
		title: "Kettle",
		startedAt: at,
		parts,
		...extra,
	});
const meeting = (parts = many(3)) => record("m", parts, { kind: "meeting" });
const file = (...records: ImportedRecord[]) => ({ records, notes: [] });
const note = (id: string, body: string) => ({
	externalId: id,
	kind: "note" as const,
	title: "Notes",
	body,
	writtenAt: at,
});
const texts = (db: ReturnType<typeof fakeDatabase>, id: string) =>
	db.read("codex", id).map((p) => p.externalId);

test("what was confirmed is not sent again", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(record("a")));
	expect(first).toMatchObject({ saved: true, refused: 0 });
	const again = await send(db.call, "codex", file(record("a")), first.memory);
	expect(again).toMatchObject({ saved: false, memory: first.memory });
	expect(db.calls).toHaveLength(1);
});

test("losing the memory resends and doubles nothing", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a", many(5))));
	await send(db.call, "codex", file(record("a", many(5))));
	expect(db.calls).toHaveLength(2);
	expect(texts(db, "a")).toEqual(["p0", "p1", "p2", "p3", "p4"]);
});

// `import_state` compares only text.
test("a renamed title or speaker is sent though every text matches", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(meeting()));
	const named = meeting(many(3).map((p) => ({ ...p, speaker: "Sam" })));
	const renamed = { ...named, title: "Lid" };
	await send(db.call, "codex", file(renamed), first.memory);
	expect(db.records.get("codex/m")?.title).toBe("Lid");
	expect(db.read("codex", "m").map((p) => p.speaker)).toEqual([
		"Sam",
		"Sam",
		"Sam",
	]);
});

test("a meeting transcribed again with fewer turns hides the rest", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(meeting()));
	await send(db.call, "codex", file(meeting(many(2))), first.memory);
	expect(texts(db, "m")).toEqual(["p0", "p1"]);
});

test("a meeting is skipped only if the database holds exactly its parts", async () => {
	const db = fakeDatabase();
	const short = await send(db.call, "codex", file(meeting(many(2))));
	await send(db.call, "codex", file(meeting(many(3))));
	// Remembered as two parts, but a third is stored.
	await send(db.call, "codex", file(meeting(many(2))), short.memory);
	expect(texts(db, "m")).toEqual(["p0", "p1"]);
});

// The database supersedes nothing for an empty batch, so sending it cannot help.
test("a meeting with no parts left is sent once", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(meeting()));
	const first = await send(db.call, "codex", file(meeting([])));
	db.calls.length = 0;
	await send(db.call, "codex", file(meeting([])), first.memory);
	expect(db.calls).toEqual([]);
});

test("a long conversation arrives in order, and grows by what is new", async () => {
	const db = fakeDatabase();
	const order = many(5000).map((p) => p.externalId);
	const first = await send(db.call, "codex", file(record("a", many(5000))));
	expect(db.calls.map((c) => c.parts)).toEqual([2000, 2000, 1000]);
	expect(texts(db, "a")).toEqual(order);
	db.calls.length = 0;
	await send(db.call, "codex", file(record("a", many(5003))), first.memory);
	expect(db.calls.map((c) => c.parts)).toEqual([3]);
	expect(texts(db, "a")).toEqual([...order, "p5000", "p5001", "p5002"]);
});

test("a long conversation sends a changed speaker and a changed text", async () => {
	const db = fakeDatabase();
	const parts = many(2500);
	const first = await send(db.call, "codex", file(record("a", parts)));
	db.calls.length = 0;
	parts[1] = { ...part(1), role: "assistant" };
	parts[2400] = part(2400, "changed");
	await send(db.call, "codex", file(record("a", parts)), first.memory);
	expect(db.calls.map((c) => c.parts)).toEqual([2]);
	expect(db.read("codex", "a")[1]?.role).toBe("assistant");
	expect(db.read("codex", "a")[2400]?.text).toBe("changed");
});

// The database can only append to a conversation too long to send whole.
test("a message that belongs earlier is saved, and reported as misplaced", async () => {
	const db = fakeDatabase();
	const parts = many(2500, 1);
	const first = await send(db.call, "codex", file(record("a", parts)));
	const earlier = file(record("a", [part(0), ...parts]));
	for (const memory of [first.memory, undefined]) {
		const sent = await send(db.call, "codex", earlier, memory);
		expect(texts(db, "a").at(-1)).toBe("p0");
		expect(sent.misplaced).toBe(memory ? 1 : 0);
	}
});

test("messages added at the end are not misplaced", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(record("a", many(2500))));
	const more = file(record("a", many(2503)));
	expect((await send(db.call, "codex", more, first.memory)).misplaced).toBe(0);
	// Another file of the same conversation is appended, as it should be.
	const other = file(record("a", many(2100, 9000)));
	expect((await send(db.call, "codex", other)).misplaced).toBe(0);
});

test("a refused call leaves no note behind in the fake either", async () => {
	const db = fakeDatabase();
	db.state.poison.add("o");
	const notes = [note("n", "x"), note("o", "y")];
	await expect(
		db.call("import_records", { source_kind: "codex", records: [], notes }),
	).rejects.toThrow();
	expect(db.notes.size).toBe(0);
});

test("a meeting goes whole in one call, or not at all", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a"), meeting(many(5000))));
	expect(db.calls.map((c) => c.parts)).toEqual([2, 5000]);
	const huge = await send(db.call, "codex", file(meeting(many(20_001))));
	expect(huge).toMatchObject({ refused: 1, memory: { records: {} } });
	expect(db.calls).toHaveLength(2);
});

test("calls stay within the record and size limits", async () => {
	const db = fakeDatabase();
	const small = Array.from({ length: 250 }, (_, n) => record(`r${n}`));
	await send(db.call, "codex", file(...small));
	expect(db.calls.map((c) => c.records)).toEqual([100, 100, 50]);
	const big = many(12).map((p) => ({ ...p, text: "é".repeat(500_000) }));
	const sent = await send(db.call, "codex", file(record("big", big)));
	expect(sent.refused).toBe(0);
	expect(texts(db, "big")).toHaveLength(12);
});

test("one refused record costs only itself, and is tried again", async () => {
	const db = fakeDatabase();
	db.state.poison.add("b");
	const all = file(record("a"), record("b"), record("c"));
	const first = await send(db.call, "codex", all);
	expect(first.refused).toBe(1);
	expect(Object.keys(first.memory.records)).toEqual(["a", "c"]);
	db.state.poison.clear();
	db.calls.length = 0;
	await send(db.call, "codex", all, first.memory);
	expect(db.calls).toEqual([{ records: 1, parts: 2, notes: 0 }]);
});

test("an unreachable database remembers nothing and refuses nothing", async () => {
	const db = fakeDatabase();
	db.state.down = true;
	await expect(send(db.call, "codex", file(record("a")))).rejects.toThrow(
		"unreachable",
	);
});

// Its hash then never matches ours, which must not mean sending for ever.
test("a text the database keeps longer is sent once", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a", [part(0, "words and more")])));
	const shorter = file(record("a", [part(0, "words")]));
	const sent = await send(db.call, "codex", shorter);
	db.calls.length = 0;
	await send(db.call, "codex", shorter, sent.memory);
	expect(db.calls).toEqual([]);
	expect(db.read("codex", "a")[0]?.text).toBe("words and more");
});

test("nor is it sent again when a long conversation grows", async () => {
	const db = fakeDatabase();
	const longer = many(2500);
	longer[0] = part(0, "words 0 and more");
	await send(db.call, "codex", file(record("a", longer)));
	const first = await send(db.call, "codex", file(record("a", many(2500))));
	db.calls.length = 0;
	await send(db.call, "codex", file(record("a", many(2503))), first.memory);
	expect(db.calls.map((c) => c.parts)).toEqual([3]);
});

test("a part the database no longer has is sent again", async () => {
	const db = fakeDatabase();
	const mine = await send(db.call, "codex", file(record("a")));
	db.records.get("codex/a")?.parts.delete("p1");
	await send(db.call, "codex", file(record("a")), mine.memory);
	expect(texts(db, "a")).toEqual(["p0", "p1"]);
});

test("a connection lost while sending refuses nothing", async () => {
	const db = fakeDatabase();
	const dropped: typeof db.call = async (name, args) => {
		if (name === "import_records") throw new Error("offline");
		return db.call(name, args);
	};
	await expect(send(dropped, "codex", file(record("a")))).rejects.toThrow(
		"offline",
	);
});

test("records that only together pass the size limit go in several calls", async () => {
	const db = fakeDatabase();
	const long = "é".repeat(500_000);
	const all = Array.from({ length: 10 }, (_, n) =>
		record(`r${n}`, [part(0, long)]),
	);
	const sent = await send(db.call, "codex", file(...all));
	expect(sent.refused).toBe(0);
	expect(db.calls.map((c) => c.records)).toEqual([6, 4]);
});

test("notes are sent when they change, all pages together", async () => {
	const db = fakeDatabase();
	const notes = [note("m:notes", "one"), note("m:notes:2", "two")];
	const pages = { records: [meeting()], notes };
	const first = await send(db.call, "codex", pages);
	await send(db.call, "codex", pages, first.memory);
	expect(db.calls.map((c) => c.notes)).toEqual([0, 2]);
	const edited = {
		...pages,
		notes: [note("m:notes", "new"), ...notes.slice(1)],
	};
	await send(db.call, "codex", edited, first.memory);
	expect(db.calls.map((c) => c.notes)).toEqual([0, 2, 2]);
});

test("a refused note is not remembered", async () => {
	const db = fakeDatabase();
	db.state.poison.add("n");
	const sent = await send(db.call, "codex", {
		records: [],
		notes: [note("n", "x"), note("o", "y")],
	});
	expect(sent).toMatchObject({ refused: 1 });
	expect(sent.memory.notes).toBeUndefined();
	expect(db.notes.size).toBe(1);
});

const unused: Memory = { records: {} };
test("an empty file asks for nothing", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(), unused);
	expect(db.calls).toEqual([]);
});

type Call = Library["call"];
type Db = ReturnType<typeof fakeDatabase>;
interface Batch {
	records: ImportedRecord[];
	notes: ReturnType<typeof note>[];
}
/** The fake, with every `import_records` asked for, and a way to fail some. */
const watched = (
	db: Db,
	fail: (batch: Batch) => Error | undefined = () => undefined,
) => {
	const asked: Batch[] = [];
	const call: Call = async (name, args) => {
		if (name === "import_records") {
			const batch = args as unknown as Batch;
			asked.push(batch);
			const error = fail(batch);
			if (error) throw error;
		}
		return db.call(name, args);
	};
	return { call, asked };
};
const holding = (id: string) => (batch: Batch) =>
	batch.records.some((r) => r.parts.some((p) => p.externalId === id));
const ids = (from: number, count: number) =>
	many(count, from).map((p) => p.externalId);
const raw = (
	id: string,
	parts: ReturnType<typeof part>[],
	kind = "conversation",
) =>
	({
		externalId: id,
		kind,
		origin: "main",
		title: "Kettle",
		startedAt: at,
		parts,
	}) as ImportedRecord;

test("an id that cannot be stored leaves out only its own record", async () => {
	const db = fakeDatabase();
	const sent = await send(db.call, "codex", {
		records: [
			record("good"),
			raw("ba\0d", [part(0)]),
			raw("ba\ud800d", [part(0)]),
			raw("x", [{ ...part(0), externalId: "p\0" }, part(1)]),
		],
		notes: [note("n\0", "x"), note("n", "y")],
	});
	expect(sent.refused).toBe(4);
	expect([...db.records.keys()]).toEqual(["codex/good"]);
	expect(db.notes.size).toBe(1);
});

test("no null or half a pair reaches the database, in any string", async () => {
	const db = fakeDatabase();
	const seen: string[] = [];
	const call: Call = (name, args) => {
		seen.push(JSON.stringify(args));
		return db.call(name, args);
	};
	const dirty = "a\0b\ud800";
	const file = {
		records: [raw("a", [{ ...part(0, dirty), speaker: dirty } as never])].map(
			(r) => ({ ...r, title: dirty, participants: [dirty] }),
		),
		notes: [{ ...note("n", dirty), title: dirty }],
	};
	const first = await send(call, "codex", file);
	expect(first.refused).toBe(0);
	expect(seen.join()).not.toMatch(/\\u0000|\\ud800/);
	expect(db.read("codex", "a")[0]?.text).toBe("ab\ufffd");
	seen.length = 0;
	await send(call, "codex", file, first.memory);
	expect(seen.join()).not.toContain('"records":[{');
});

test.each([1, 2500])(
	"a text written over since is sent again (%i parts)",
	async (count) => {
		const db = fakeDatabase();
		const chat = (text: string) =>
			file(record("a", [part(0, text), ...many(count - 1, 1)]));
		const first = await send(db.call, "codex", chat("final"));
		await send(db.call, "codex", chat("draft"));
		await send(db.call, "codex", chat("final"), first.memory);
		expect(db.read("codex", "a")[0]?.text).toBe("final");
	},
);

test.each([1, 2500])(
	"a longer stored text is accepted until it changes (%i parts)",
	async (count) => {
		const db = fakeDatabase();
		const stored = (text: string) =>
			send(
				db.call,
				"codex",
				file(record("a", [part(0, text), ...many(count - 1, 1)])),
			);
		await stored("one two three");
		const mine = file(record("a", [part(0, "one"), ...many(count - 1, 1)]));
		const first = await send(db.call, "codex", mine);
		const { call, asked } = watched(db);
		const again = await send(call, "codex", mine, first.memory);
		expect(asked).toEqual([]);
		await stored("one two three four");
		await send(call, "codex", mine, again.memory);
		expect(asked.length).toBeGreaterThan(0);
		asked.length = 0;
	},
);

test("a meeting listed twice in a file keeps every part", async () => {
	for (const copies of [
		[2, 3],
		[3, 2],
	]) {
		const db = fakeDatabase();
		const twice = file(...copies.map((n) => meeting(many(n))));
		const first = await send(db.call, "codex", twice);
		await send(db.call, "codex", twice, first.memory);
		expect(texts(db, "m")).toEqual(ids(0, 3));
		expect(db.calls).toHaveLength(1);
	}
});

test("of two files holding a meeting, the older is not sent", async () => {
	const db = fakeDatabase();
	const held: Record<string, { from: string; at: number }> = {};
	const from = (name: string, when: number, count: number) =>
		send(
			db.call,
			"codex",
			{
				records: [meeting(many(count))],
				notes: [{ ...note("m:notes", name), recordExternalId: "m" }],
			},
			undefined,
			{ meetings: { from: name, at: when, held } },
		);
	await from("new", 2, 4);
	const old = await from("old", 1, 2);
	expect(old).toMatchObject({ saved: false, refused: 0 });
	expect(texts(db, "m")).toEqual(ids(0, 4));
	expect(db.pages("codex", "m").map((n) => n.body)).toEqual(["new"]);
	// Gone from the database: the older copy is better than none.
	db.records.clear();
	await from("old", 1, 2);
	expect(texts(db, "m")).toEqual(ids(0, 2));
	// And the newer one still wins when it comes back.
	await from("new", 2, 4);
	expect(texts(db, "m")).toEqual(ids(0, 4));
});

test("notes are sent again when a record of theirs is gone", async () => {
	const db = fakeDatabase();
	const both = { records: [meeting()], notes: [note("m:notes", "one")] };
	const first = await send(db.call, "codex", both);
	db.records.clear();
	db.notes.clear();
	await send(db.call, "codex", both, first.memory);
	expect(db.notes.size).toBe(1);
});

test("a change of account stops the send and remembers nothing more", async () => {
	const db = fakeDatabase();
	let who = "a";
	const kept: Memory[] = [];
	const { call, asked } = watched(db);
	const switching: Call = async (name, args) => {
		const out = await call(name, args);
		if (asked.length === 2) who = "b";
		return out;
	};
	const sending = send(
		switching,
		"codex",
		file(record("x", many(5000))),
		undefined,
		{
			account: () => who,
			keep: (memory) => kept.push(structuredClone(memory)),
		},
	);
	await expect(sending).rejects.toThrow(AccountChanged);
	expect(asked).toHaveLength(2);
	expect(Object.keys(kept.at(-1)?.records.x?.parts ?? {})).toHaveLength(2000);
});

test("lost answers do not restart a long chat", async () => {
	const db = fakeDatabase();
	const { call, asked } = watched(db);
	let n = 0;
	// Saves, then loses every other answer.
	const lossy: Call = async (name, args) => {
		const out = await call(name, args);
		if (name === "import_records" && ++n % 2 === 0) throw new Error("offline");
		return out;
	};
	let memory: Memory | undefined;
	const chat = file(record("x", many(9000)));
	for (let tries = 0; tries < 9; tries++)
		try {
			memory = (
				await send(lossy, "codex", chat, memory, {
					keep: (m) => (memory = structuredClone(m)),
				})
			).memory;
			break;
		} catch {}
	expect(texts(db, "x")).toEqual(ids(0, 9000));
	expect(asked.length).toBeLessThan(10);
});

test.each([
	["short", 30, 20],
	["long", 5000, 2500],
])("one refused message is all a %s chat loses", async (_, count, bad) => {
	const db = fakeDatabase();
	const chat = file(record("x", many(count)));
	const { call } = watched(db, (b) =>
		holding(`p${bad}`)(b) ? new Rejected("no") : undefined,
	);
	const sent = await send(call, "codex", chat);
	expect(sent).toMatchObject({ refused: 1, later: 0 });
	const without = ids(0, count).filter((id) => id !== `p${bad}`);
	expect(texts(db, "x")).toEqual(without);
	// Repaired: a long chat can only append it.
	const repaired = await send(db.call, "codex", chat, sent.memory);
	expect(texts(db, "x")).toHaveLength(count);
	expect(repaired.misplaced).toBe(count > 2000 ? 1 : 0);
	expect(texts(db, "x").at(-1)).toBe(
		count > 2000 ? `p${bad}` : `p${count - 1}`,
	);
});

test("a record refused for itself is not split message by message", async () => {
	const db = fakeDatabase();
	db.state.poison.add("x");
	const { call, asked } = watched(db);
	const sent = await send(call, "codex", file(record("x", many(2000))));
	expect(sent).toMatchObject({ refused: 1, memory: { records: {} } });
	expect(asked).toHaveLength(2);
});

test.each([
	null,
	{},
	[],
	"x",
	{ records: null },
	{ records: { a: null } },
	{ records: { a: { digest: 5, parts: "no" } }, notes: 7 },
])("memory damaged as %j counts as none", async (damaged) => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a")), damaged as never);
	expect(texts(db, "a")).toEqual(["p0", "p1"]);
});

test("ids named like object fields are not taken as stored or remembered", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("constructor", [part(0)])));
	const more = file(
		record("constructor", [part(0), { ...part(1), externalId: "constructor" }]),
	);
	const sent = await send(db.call, "codex", more);
	expect(texts(db, "constructor")).toEqual(["p0", "constructor"]);
	const { call, asked } = watched(db);
	await send(call, "codex", more, JSON.parse(JSON.stringify(sent.memory)));
	expect(asked).toEqual([]);
});

test("a meeting with a message listed twice is sent once", async () => {
	const db = fakeDatabase();
	const twice = file(meeting([part(0), part(0), part(1)]));
	const first = await send(db.call, "codex", twice);
	await send(db.call, "codex", twice, first.memory);
	expect(db.calls).toHaveLength(1);
});

test("a refused page costs its whole note, and no other", async () => {
	const db = fakeDatabase();
	const pages = (name: string) =>
		[1, 2, 3].map((n) => note(n > 1 ? `${name}:${n}` : name, `${name} ${n}`));
	const before = {
		records: [],
		notes: [...pages("a:notes"), ...pages("b:notes")],
	};
	const first = await send(db.call, "codex", before);
	const edited = {
		records: [],
		notes: before.notes.map((n) => ({ ...n, body: `${n.body}!` })),
	};
	const { call, asked } = watched(db, (b) =>
		b.notes.some((n) => n.externalId === "a:notes:2")
			? new Rejected("no")
			: undefined,
	);
	const sent = await send(call, "codex", edited, first.memory);
	expect(sent.refused).toBe(1);
	for (const batch of asked)
		for (const name of ["a:notes", "b:notes"])
			expect([0, 3]).toContain(
				batch.notes.filter((n) => n.externalId.startsWith(name)).length,
			);
	expect(db.notes.get("codex/b:notes:3")?.body).toBe("b:notes 3!");
	expect(db.notes.get("codex/a:notes")?.body).toBe("a:notes 1");
});

test("a call too slow is halved until it goes through", async () => {
	const db = fakeDatabase();
	const all = file(...Array.from({ length: 40 }, (_, n) => record(`r${n}`)));
	const { call } = watched(db, (b) =>
		b.records.length > 5 ? new TooSlow("slow") : undefined,
	);
	expect(await send(call, "codex", all)).toMatchObject({
		refused: 0,
		later: 0,
	});
	expect(db.records.size).toBe(40);
});

test("what is too slow even alone waits for another sync", async () => {
	const db = fakeDatabase();
	const all = {
		records: [
			record("a"),
			meeting(many(3)),
			record("x", many(5000)),
			record("b"),
		],
		notes: [note("slow:notes", "x"), note("n", "y")],
	};
	const { call } = watched(db, (b) =>
		b.records.some((r) => r.externalId === "m") ||
		holding("p2500")(b) ||
		b.notes.some((n) => n.externalId === "slow:notes")
			? new TooSlow("slow")
			: undefined,
	);
	const sent = await send(call, "codex", all);
	expect(sent).toMatchObject({ refused: 0, later: 3 });
	expect(Object.keys(sent.memory.records).sort()).toEqual(["a", "b", "x"]);
	expect(sent.memory.records.x?.digest).toBe("");
	expect(sent.memory.notes).toBeUndefined();
	// Nothing after the slow message went ahead of it.
	expect(texts(db, "x")).toEqual(ids(0, 2500));
	const next = await send(db.call, "codex", all, sent.memory);
	expect(next).toMatchObject({ refused: 0, later: 0, misplaced: 0 });
	expect(texts(db, "x")).toEqual(ids(0, 5000));
	expect(texts(db, "m")).toEqual(ids(0, 3));
});

test("asking what is stored is halved too", async () => {
	const db = fakeDatabase();
	const call: Call = async (name, args) => {
		const asked = (args as { external_ids?: string[] }).external_ids;
		if (asked && (asked.length > 1 || asked[0] === "b"))
			throw new TooSlow("slow");
		return db.call(name, args);
	};
	const sent = await send(
		call,
		"codex",
		file(record("a"), record("b"), record("c")),
	);
	expect(sent).toMatchObject({ later: 1, refused: 0 });
	expect([...db.records.keys()].sort()).toEqual(["codex/a", "codex/c"]);
});

// Each of these rules could be broken without any earlier test noticing.
test.each([
	["role", { role: "assistant" as const }],
	["speaker", { speaker: "Sam" }],
	["time", { saidAt: "2026-03-01T10:00:00Z" }],
])("a long chat sends a message whose %s alone changed", async (_, change) => {
	const db = fakeDatabase();
	const parts = many(2500);
	const first = await send(db.call, "codex", file(record("a", parts)));
	db.calls.length = 0;
	parts[7] = { ...part(7), ...change };
	await send(db.call, "codex", file(record("a", parts)), first.memory);
	expect(db.calls.map((c) => c.parts)).toEqual([1]);
});

test("a long chat's new title is sent with no message", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(record("a", many(2500))));
	db.calls.length = 0;
	await send(
		db.call,
		"codex",
		file(record("a", many(2500), { title: "Lid" })),
		first.memory,
	);
	expect(db.calls).toEqual([{ records: 1, parts: 0, notes: 0 }]);
});

test("a meeting over the part limit is not even asked for", async () => {
	const db = fakeDatabase();
	const { call, asked } = watched(db);
	await send(call, "codex", file(meeting(many(20_001))));
	expect(asked).toEqual([]);
});

// Just under 7 MB of JSON, so that the allowance per part or the title tips it.
test.each([
	["each part's allowance", 100, 0],
	["the title", 7, 400],
])("a record's size counts %s", async (_, count, title) => {
	const db = fakeDatabase();
	const empty = JSON.stringify(part(0, "")).length;
	const each = Math.floor((7_000_000 - 200) / count) - empty;
	const parts = many(count).map((p) => ({ ...p, text: "x".repeat(each) }));
	const sent = await send(
		db.call,
		"codex",
		file(record("a", parts, { title: "t".repeat(title || 1) })),
	);
	// Too big to send whole, so it is remembered message by message.
	expect(sent.memory.records.a?.parts).toBeDefined();
});

test("records share a call only within the part limit", async () => {
	const db = fakeDatabase();
	const { call, asked } = watched(db);
	await send(
		call,
		"codex",
		file(...["a", "b", "c"].map((id) => record(id, many(900)))),
	);
	expect(asked.map((b) => b.records.length)).toEqual([2, 1]);
});

test("a conversation holding more than this file does is left alone", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a", many(2, 50))));
	const mine = file(record("a", many(2)));
	const first = await send(db.call, "codex", mine);
	db.calls.length = 0;
	await send(db.call, "codex", mine, first.memory);
	expect(db.calls).toEqual([]);
});

test("a record with no message is sent again once the database lacks it", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(record("a", [])));
	db.records.clear();
	await send(db.call, "codex", file(record("a", [])), first.memory);
	expect(db.records.size).toBe(1);
});

test("a chat left incomplete is not also counted as misplaced", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a", many(2500, 1))));
	const { call } = watched(db, (b) =>
		holding("p0")(b) ? new Rejected("no") : undefined,
	);
	const sent = await send(
		call,
		"codex",
		file(record("a", [part(0), ...many(2500, 1)])),
	);
	expect(sent).toMatchObject({ refused: 1, misplaced: 0 });
});

test("messages a long chat has lost from the database are sent again", async () => {
	const db = fakeDatabase();
	const chat = file(record("a", many(2500)));
	const first = await send(db.call, "codex", chat);
	db.records.get("codex/a")?.parts.delete("p7");
	await send(db.call, "codex", chat, first.memory);
	expect(texts(db, "a")).toHaveLength(2500);
});

test("copies of a meeting that share no message are all kept", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(meeting(many(2)), meeting(many(2, 5))));
	expect(texts(db, "m").sort()).toEqual(["p0", "p1", "p5", "p6"]);
});

test("the same file is sent though it now looks older", async () => {
	const db = fakeDatabase();
	const held: Record<string, { from: string; at: number }> = {};
	const from = (name: string, when: number, count: number) =>
		send(db.call, "codex", file(meeting(many(count))), undefined, {
			meetings: { from: name, at: when, held },
		});
	await from("a", 5, 4);
	await from("a", 1, 3);
	expect(texts(db, "m")).toEqual(ids(0, 3));
	// And that is what another file now has to be newer than.
	await from("b", 2, 2);
	expect(texts(db, "m")).toEqual(ids(0, 2));
});

test("what is handed back to keep is always well formed", async () => {
	const db = fakeDatabase();
	const damaged = { records: { other: { digest: 5, parts: "no" } } };
	const kept: Memory[] = [];
	await send(db.call, "codex", file(record("a")), damaged as never, {
		keep: (memory) => kept.push(memory),
	});
	expect(kept.map((m) => shape.safeParse(m).success)).toEqual([true, true]);
});

test("a new message named like an object field is seen as new", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a", many(2500))));
	const early = { ...part(0), externalId: "constructor" };
	const sent = await send(
		db.call,
		"codex",
		file(record("a", [early, ...many(2500)])),
	);
	expect(sent.misplaced).toBe(1);
});

test("a meeting is never split, whatever is wrong with it", async () => {
	const db = fakeDatabase();
	const { call, asked } = watched(db, (b) =>
		holding("p1")(b) ? new Rejected("no") : undefined,
	);
	const sent = await send(call, "codex", file(meeting()));
	expect(sent).toMatchObject({ refused: 1, memory: { records: {} } });
	expect(asked).toHaveLength(1);
});

test("calls are filled to the limits, not past them", async () => {
	const db = fakeDatabase();
	const { call, asked } = watched(db);
	const big = many(12).map((p) => ({ ...p, text: "é".repeat(500_000) }));
	await send(call, "codex", file(record("big", big)));
	expect(asked.map((b) => b.records[0]?.parts.length)).toEqual([6, 6]);
	asked.length = 0;
	const notes = Array.from({ length: 60 }, (_, n) => [
		note(`n${n}`, "one"),
		note(`n${n}:2`, "two"),
	]).flat();
	await send(call, "codex", { records: [], notes });
	expect(asked.map((b) => b.notes.length)).toEqual([100, 20]);
});

test("of a meeting's copies of one message, the longer is sent", async () => {
	const db = fakeDatabase();
	const short = meeting([part(0, "words"), part(1)]);
	const long = meeting([part(0, "words and more")]);
	await send(db.call, "codex", file(long, short));
	expect(db.read("codex", "m")[0]?.text).toBe("words and more");
});

test("a file that was newer keeps the meeting after an older one had it", async () => {
	const db = fakeDatabase();
	const held: Record<string, { from: string; at: number }> = {};
	const from = (name: string, when: number, count: number) =>
		send(db.call, "codex", file(meeting(many(count))), undefined, {
			meetings: { from: name, at: when, held },
		});
	await from("old", 1, 2);
	await from("new", 2, 4);
	await from("old", 1, 3);
	expect(texts(db, "m")).toEqual(ids(0, 4));
});

// The record is tried again without messages, and that failure is what counts.
test.each([
	[new Rejected("no"), new TooSlow("slow"), { refused: 0, later: 1 }],
	[new TooSlow("slow"), new Rejected("no"), { refused: 1, later: 0 }],
])("after %o, a record failing alone with %o", async (first, alone, counts) => {
	const db = fakeDatabase();
	const { call } = watched(db, (b) =>
		b.records[0]?.parts.length ? first : alone,
	);
	const sent = await send(call, "codex", file(record("a")));
	expect(sent).toMatchObject(counts);
});

test("a chat with one message refused still says the rest waits", async () => {
	const db = fakeDatabase();
	const { call } = watched(db, (b) => {
		if (holding("p100")(b)) return new Rejected("no");
		return holding("p2500")(b) ? new TooSlow("slow") : undefined;
	});
	const sent = await send(call, "codex", file(record("x", many(5000))));
	expect(sent).toMatchObject({ refused: 1, later: 1 });
});

test("a meeting named like a prototype still has its owning file", async () => {
	const db = fakeDatabase();
	const held: Record<string, { from: string; at: number }> = {};
	const from = (name: string, when: number, count: number) =>
		send(
			db.call,
			"codex",
			file(record("__proto__", many(count), { kind: "meeting" })),
			undefined,
			{ meetings: { from: name, at: when, held } },
		);
	await from("new", 2, 4);
	await from("old", 1, 2);
	expect(texts(db, "__proto__")).toEqual(ids(0, 4));
});

test("a partly read meeting is sent only where nothing is stored", async () => {
	const db = fakeDatabase();
	const both = (turns: number) => ({
		records: [meeting(many(turns))],
		notes: [{ ...note("m:notes", `${turns}`), recordExternalId: "m" }],
	});
	const partly = { partial: true };
	const first = await send(db.call, "codex", both(3), undefined, partly);
	expect(first.memory).toEqual({ records: {} });
	expect(texts(db, "m")).toEqual(ids(0, 3));
	const again = await send(db.call, "codex", both(1), first.memory, partly);
	expect(again).toMatchObject({ saved: false, refused: 0, later: 0 });
	expect(texts(db, "m")).toEqual(ids(0, 3));
	expect(db.pages("codex", "m").map((n) => n.body)).toEqual(["3"]);
});

test("a partly read conversation is sent as usual", async () => {
	const db = fakeDatabase();
	await send(db.call, "codex", file(record("a", many(1))));
	const sent = await send(db.call, "codex", file(record("a")), undefined, {
		partial: true,
	});
	expect(texts(db, "a")).toEqual(["p0", "p1"]);
	expect(Object.keys(sent.memory.records)).toEqual(["a"]);
});

test("a partly read meeting owns nothing and is never handed back to keep", async () => {
	const db = fakeDatabase();
	const held: Record<string, { from: string; at: number }> = {};
	const kept: Memory[] = [];
	const whole = file(meeting(many(3)));
	const before = (await send(db.call, "codex", whole)).memory;
	db.records.clear();
	await send(db.call, "codex", file(meeting(many(1))), before, {
		partial: true,
		keep: (memory) => kept.push(memory),
		meetings: { from: "new", at: 2, held },
	});
	expect(kept.map((memory) => memory.records)).toEqual([{}, {}]);
	expect(held).toEqual({});
});

// Until the database says what it holds, nobody knows whose notes are newer.
test("notes wait with a meeting the database was too slow to describe", async () => {
	const db = fakeDatabase();
	const held: Record<string, { from: string; at: number }> = {};
	const from = (call: Call, name: string, when: number) =>
		send(
			call,
			"codex",
			{
				records: [meeting()],
				notes: [{ ...note("m:notes", name), recordExternalId: "m" }],
			},
			undefined,
			{ meetings: { from: name, at: when, held } },
		);
	await from(db.call, "new", 2);
	const slow: Call = async (name, args) => {
		if (name === "import_state") throw new TooSlow("slow");
		return db.call(name, args);
	};
	const old = await from(slow, "old", 1);
	expect(old).toMatchObject({ later: 1, saved: false });
	expect(db.pages("codex", "m").map((n) => n.body)).toEqual(["new"]);
	// Once it answers, the file's notes are its to send if it is the newer one.
	const next = await from(db.call, "newest", 3);
	expect(next.saved).toBe(true);
	expect(db.pages("codex", "m").map((n) => n.body)).toEqual(["newest"]);
});

/** The database refuses a call that lists one record twice. */
function once(db: ReturnType<typeof fakeDatabase>) {
	const { call } = watched(db, (b) => {
		const ids = b.records.map((r) => r.externalId);
		return new Set(ids).size < ids.length ? new Rejected("twice") : undefined;
	});
	return call;
}

// One chat in two halves, each listed as the whole record.
test.each([3, 2500])(
	"halves of %i messages arrive in order",
	async (length) => {
		const early = record("a", many(length), { title: "Early" });
		const late = record("a", many(length, length), {
			title: "Late",
			startedAt: "2026-03-02T09:00:00Z",
		});
		for (const listed of [
			[early, late],
			[late, early],
		]) {
			const db = fakeDatabase();
			const call = once(db);
			const sent = await send(call, "codex", file(...listed));
			expect(sent).toMatchObject({ refused: 0, later: 0, misplaced: 0 });
			expect(texts(db, "a")).toEqual(ids(0, length * 2));
			expect(db.records.get("codex/a")?.title).toBe("Early");
			db.calls.length = 0;
			const again = await send(call, "codex", file(...listed), sent.memory);
			expect(again).toMatchObject({ saved: false, memory: sent.memory });
			expect(db.calls).toEqual([]);
		}
	},
);

test("a second listing waits until the first is saved", async () => {
	const db = fakeDatabase();
	const { call, asked } = watched(db, (b) =>
		holding("p0")(b) ? new TooSlow("slow") : undefined,
	);
	const late = record("a", many(2, 2), { startedAt: "2026-03-02T09:00:00Z" });
	const sent = await send(call, "codex", file(late, record("a")));
	expect(sent).toMatchObject({ later: 1, saved: false });
	expect(asked.some((b) => holding("p2")(b))).toBe(false);
	const next = await send(
		db.call,
		"codex",
		file(late, record("a")),
		sent.memory,
	);
	expect(next.saved).toBe(true);
	expect(texts(db, "a")).toEqual(ids(0, 4));
});

test("a message only in the second listing is not forgotten", async () => {
	const db = fakeDatabase();
	const call = once(db);
	const first = await send(call, "codex", file(record("a"), record("a")));
	await send(
		call,
		"codex",
		file(record("a"), record("a", many(3))),
		first.memory,
	);
	expect(texts(db, "a")).toEqual(ids(0, 3));
});

test("an empty second listing does not finish the record early", async () => {
	const db = fakeDatabase();
	const empty = record("a", [], { title: "Lid" });
	const { call } = watched(db, (b) =>
		b.records[0]?.title === "Lid" ? new TooSlow("slow") : undefined,
	);
	const sent = await send(call, "codex", file(record("a"), empty));
	expect(sent.memory.records.a?.digest).toBe("");
});

test("a change in the second listing alone is sent", async () => {
	const db = fakeDatabase();
	const call = once(db);
	const listed = (role: "user" | "assistant") =>
		file(record("a"), record("a", [{ ...part(2), role }]));
	const first = await send(call, "codex", listed("user"));
	await send(call, "codex", listed("assistant"), first.memory);
	expect(db.read("codex", "a")[2]?.role).toBe("assistant");
});

test("one long listing makes the record a long one", async () => {
	const db = fakeDatabase();
	const long = record("a", many(2500, 2));
	const sent = await send(once(db), "codex", file(record("a"), long));
	expect(sent.refused).toBe(0);
	expect(texts(db, "a")).toEqual(ids(0, 2502));
});

test("of a message in two listings, the shorter copy is not sent again", async () => {
	const db = fakeDatabase();
	const short = record("a", [part(0, "words")]);
	const long = (count: number) =>
		record("a", [part(0, "words and more"), ...many(count, 1)]);
	const first = await send(db.call, "codex", file(short, long(2500)));
	db.calls.length = 0;
	await send(db.call, "codex", file(short, long(2501)), first.memory);
	expect(db.calls.reduce((sum, c) => sum + c.parts, 0)).toBe(1);
});

// The words are stored, so only the memory says the new role is still owed.
test("half a record confirmed does not finish it", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(record("a")));
	const changed = file(
		record(
			"a",
			many(2).map((p) => ({ ...p, role: "assistant" as const })),
		),
	);
	const { call } = watched(db, (b) =>
		holding("p1")(b) ? new TooSlow("slow") : undefined,
	);
	const half = await send(call, "codex", changed, first.memory);
	await send(db.call, "codex", changed, half.memory);
	expect(db.read("codex", "a").map((p) => p.role)).toEqual([
		"assistant",
		"assistant",
	]);
});

// The old lines stay, hidden; `import_state` must not count them.
test("after a new transcription there is nothing more to send", async () => {
	const db = fakeDatabase();
	const first = await send(db.call, "codex", file(meeting()));
	const again = meeting(many(3).map((p) => ({ ...p, text: `new ${p.text}` })));
	const second = await send(db.call, "codex", file(again), first.memory);
	expect(db.hidden("codex", "m")).toHaveLength(3);
	db.calls.length = 0;
	for (const memory of [second.memory, undefined]) {
		const sent = await send(db.call, "codex", file(again), memory);
		expect(sent).toMatchObject({ refused: 0, later: 0 });
		if (memory) expect(db.calls).toEqual([]);
	}
	expect(db.hidden("codex", "m")).toHaveLength(3);
});

test("a restored meeting gets its notes back after a lost connection", async () => {
	const db = fakeDatabase();
	const both = { records: [meeting()], notes: [note("m:notes", "one")] };
	const first = await send(db.call, "codex", both);
	db.records.clear();
	db.notes.clear();
	let kept = first.memory;
	const cut: Call = async (name, args) => {
		if ((args as { notes?: unknown[] }).notes?.length) throw new Error("down");
		return db.call(name, args);
	};
	await expect(
		send(cut, "codex", both, first.memory, {
			keep: (memory) => {
				kept = memory;
			},
		}),
	).rejects.toThrow("down");
	await send(db.call, "codex", both, kept);
	expect(db.notes.size).toBe(1);
});

// Sent in two calls, the second would overwrite the first and both be "saved".
test("a record with two messages of one id is refused, not split", async () => {
	const db = fakeDatabase();
	const twice = record("a", [part(0, "one"), part(1), part(0, "other")]);
	const sent = await send(db.call, "codex", file(twice, record("b")));
	expect(sent).toMatchObject({ refused: 1, later: 0 });
	expect(texts(db, "a")).toEqual([]);
	expect(Object.keys(sent.memory.records)).toEqual(["b"]);
});

test("a long chat with two messages of one id is refused before it is cut", async () => {
	const db = fakeDatabase();
	const long = record("a", [...many(2500), part(0, "other")]);
	const sent = await send(db.call, "codex", file(long));
	expect(sent).toMatchObject({ refused: 1, later: 0, saved: false });
	expect(db.calls).toEqual([]);
});

test("a long chat's fuller copy of a message goes once, in its first place", async () => {
	const db = fakeDatabase();
	const long = record("a", [...many(2500), part(0, "words 0 and more")]);
	const sent = await send(db.call, "codex", file(long));
	expect(sent.refused).toBe(0);
	expect(texts(db, "a")).toEqual(ids(0, 2500));
	expect(db.read("codex", "a")[0]?.text).toBe("words 0 and more");
});
