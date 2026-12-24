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
