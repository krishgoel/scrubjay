import { expect, test } from "bun:test";
import { fakeDatabase } from "./database.ts";

test("of a record listed twice, the earliest moment is its start", async () => {
	const db = fakeDatabase();
	const listed = (startedAt: string) => ({
		externalId: "a",
		kind: "conversation",
		title: "Kettle",
		startedAt,
		parts: [],
	});
	// The second is 07:00 UTC, though it reads as the later of the two.
	const records = ["2026-03-01T08:00:00Z", "2026-03-01T09:00:00+02:00"].map(
		listed,
	);
	await db.call("import_records", {
		source_kind: "codex",
		records,
		notes: [],
	});
	expect(db.records.get("codex/a")?.startedAt).toBe(records[1]?.startedAt);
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
