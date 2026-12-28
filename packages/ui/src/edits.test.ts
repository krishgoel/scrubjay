import { expect, test } from "bun:test";
import { desktopContract } from "@scrubjay/core";
import { sample } from "@scrubjay/core/sample";
import { memoryEdit, noteEdit, recordEdit, unlessDeclined } from "./edits.ts";
import { textFrom } from "./memory-fields.tsx";

test("an edited memory keeps everything that wasn't edited", () => {
	const base = {
		...(sample.memories[0] as (typeof sample.memories)[number]),
		about: "Sam",
		applies_when: "Planning",
		valid_from: "2026-03-01",
	};
	const input = desktopContract["memories.save"].input.parse(
		memoryEdit(base, { ...textFrom(base), statement: " New words " }),
	);
	expect(input).toEqual({
		id: base.id,
		version: base.version,
		kind: base.kind,
		statement: "New words",
		about: "Sam",
		project: base.project_id ?? undefined,
		appliesWhen: "Planning",
		validFrom: "2026-03-01",
	});
});

test("every kind of note can be saved again and stays where it was", () => {
	for (const base of sample.notes) {
		const input = desktopContract["notes.save"].input.parse(
			noteEdit(base, { title: "New title", body: "New text" }),
		);
		expect(input.id).toBe(base.id);
		expect(input.kind).toBe(base.kind);
		expect(input.record_id).toBe(base.record_id ?? undefined);
		expect(input.day).toBe(base.day ?? undefined);
		expect(input.project).toBe(base.project_id ?? undefined);
	}
});

test("saying no to the app's question is not a failure", async () => {
	const rejected = (message: string) => Promise.reject(new Error(message));
	expect(await unlessDeclined(Promise.resolve({}))).toBe(true);
	expect(await unlessDeclined(rejected("Cancelled."))).toBe(false);
	await expect(unlessDeclined(rejected("Couldn't reach."))).rejects.toThrow(
		"Couldn't reach.",
	);
});

const theirs = {
	id: "rec_000000000001" as never,
	version: 2,
	title: "From the source",
	project_id: "proj_000000000001" as never,
	imported_title: null,
	project_by_owner: false,
};

test("editing only the project doesn't freeze the source's title", () => {
	// An import can change that title without changing the version.
	expect(recordEdit(theirs, { title: "From the source", project: "" })).toEqual(
		{ id: theirs.id, version: 2, title: "", project: "" },
	);
	// The owner's own title is sent again, or it would go back to the source's.
	const mine = { ...theirs, imported_title: "Older" };
	expect(
		recordEdit(mine, { title: mine.title, project: mine.project_id }).title,
	).toBe("From the source");
});

test("a record's project is only sent when the owner chose it", () => {
	const same = { title: "Renamed", project: theirs.project_id };
	expect(recordEdit(theirs, same)).toEqual({
		id: theirs.id,
		version: 2,
		title: "Renamed",
	});
	const chosen = { ...theirs, project_by_owner: true, project_id: null };
	expect(recordEdit(chosen, { title: "Renamed", project: "" }).project).toBe(
		"",
	);
});
