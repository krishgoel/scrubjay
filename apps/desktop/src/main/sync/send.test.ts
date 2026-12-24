import { expect, test } from "bun:test";
import { type ImportedRecord, importedRecord } from "@scrubjay/core";
import { type Memory, Rejected, send } from "./send.ts";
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

test("after a refused piece no later piece is sent", async () => {
	const db = fakeDatabase();
	let calls = 0;
	const second: typeof db.call = (name, args) => {
		if (name === "import_records" && ++calls === 2) throw new Rejected("no");
		return db.call(name, args);
	};
	const sent = await send(second, "codex", file(record("a", many(5000))));
	expect(sent).toMatchObject({ refused: 1, memory: { records: {} } });
	expect(texts(db, "a")).toHaveLength(2000);
	await send(db.call, "codex", file(record("a", many(5000))), sent.memory);
	expect(texts(db, "a")).toEqual(many(5000).map((p) => p.externalId));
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
