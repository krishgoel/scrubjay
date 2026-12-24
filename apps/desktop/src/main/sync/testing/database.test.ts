import { expect, test } from "bun:test";
import { fakeDatabase } from "./database.ts";

const base = {
	externalId: "r",
	kind: "conversation",
	title: "Kettle",
	startedAt: "2026-03-01T09:00:00Z",
	parts: [] as { externalId: string; role: string; text: string }[],
};
const put = (
	db: ReturnType<typeof fakeDatabase>,
	records: object[],
	notes: object[] = [],
) => db.call("import_records", { source_kind: "codex", records, notes });

test("a call that lists one record twice is refused", async () => {
	const db = fakeDatabase();
	await expect(put(db, [base, base])).rejects.toThrow();
	expect(db.records.size).toBe(0);
});

test("the earlier moment is the start, though it reads as the later", async () => {
	const db = fakeDatabase();
	// The second is 07:00 UTC.
	const times = ["2026-03-01T08:00:00Z", "2026-03-01T09:00:00+02:00"];
	for (const startedAt of times) await put(db, [{ ...base, startedAt }]);
	expect(db.records.get("codex/r")?.startedAt).toBe(times[1]);
});

const meeting = (...texts: string[]) => ({
	...base,
	kind: "meeting",
	parts: texts.map((text, n) => ({
		externalId: `p${n}`,
		role: "user",
		speaker: n ? "" : "Sam",
		text,
	})),
});

test("a meeting line whose words changed is kept, hidden", async () => {
	const db = fakeDatabase();
	await put(db, [meeting("one", "two")]);
	await put(db, [meeting("uno", "two")]);
	expect(db.read("codex", "r").map((p) => [p.text, p.speaker])).toEqual([
		["uno", "Sam"],
		["two", ""],
	]);
	expect(db.hidden("codex", "r").map((p) => p.text)).toEqual(["one"]);
	// The first words again: the hidden line returns, and no third is made.
	await put(db, [meeting("one", "two")]);
	expect(db.read("codex", "r").map((p) => p.text)).toEqual(["one", "two"]);
	expect(db.hidden("codex", "r").map((p) => p.text)).toEqual(["uno"]);
});

test("a new ending of the kind the database ignores hides nothing", async () => {
	const db = fakeDatabase();
	await put(db, [meeting("one")]);
	await put(db, [meeting("one [...]\u200b")]);
	expect(db.hidden("codex", "r")).toEqual([]);
});

test("a message listed twice keeps its first place", async () => {
	const db = fakeDatabase();
	const parts = ["a", "b", "a"].map((externalId) => ({
		externalId,
		role: "user",
		text: "one",
	}));
	const record = {
		externalId: "r",
		kind: "conversation",
		title: "Kettle",
		startedAt: "2026-03-01T09:00:00Z",
		parts,
	};
	await db.call("import_records", {
		source_kind: "codex",
		records: [record],
		notes: [],
	});
	expect(db.read("codex", "r").map((p) => p.externalId)).toEqual(["a", "b"]);
});

test("a record's end is the latest it was ever given", async () => {
	const db = fakeDatabase();
	for (const hour of ["11", "13", "12"])
		await put(db, [{ ...base, endedAt: `2026-03-01T${hour}:00:00Z` }]);
	await put(db, [base]);
	expect(db.records.get("codex/r")?.endedAt).toBe("2026-03-01T13:00:00Z");
});

test("a note keeps its record when a later copy names none", async () => {
	const db = fakeDatabase();
	const page = {
		externalId: "r:notes",
		kind: "note",
		title: "Notes",
		body: "one",
		writtenAt: "2026-03-01T09:00:00Z",
	};
	await put(db, [base], [{ ...page, recordExternalId: "r" }]);
	await put(db, [], [{ ...page, body: "two" }]);
	expect(db.pages("codex", "r").map((note) => note.body)).toEqual(["two"]);
});

// Postgres writes a space after each colon and comma, and counts those too.
test("a batch is measured as the database writes it", async () => {
	const db = fakeDatabase();
	const parts = Array.from({ length: 2000 }, (_, n) => ({
		externalId: `p${n}`,
		role: "user",
		text: "x".repeat(3950),
	}));
	const record = { ...base, parts };
	expect(Buffer.byteLength(JSON.stringify([[record], []]))).toBeLessThan(
		8_000_000,
	);
	await expect(put(db, [record])).rejects.toThrow();
});

test("a note waits for the record its latest copy names", async () => {
	const db = fakeDatabase();
	const page = (recordExternalId: string) => ({
		externalId: "n",
		kind: "note",
		title: "Notes",
		body: "one",
		writtenAt: "2026-03-01T09:00:00Z",
		recordExternalId,
	});
	await put(db, [], [page("x")]);
	await put(db, [], [page("r")]);
	await put(db, [base]);
	expect(db.pages("codex", "r")).toHaveLength(1);
});

test("a meeting stored before its transcript takes the later title", async () => {
	const db = fakeDatabase();
	await put(db, [{ ...meeting(), title: "Recording 1" }]);
	const later = "2026-03-01T10:00:00Z";
	await put(db, [{ ...meeting("one"), title: "Review", startedAt: later }]);
	expect(db.records.get("codex/r")?.title).toBe("Review");
});
