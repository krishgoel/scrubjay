import { expect, test } from "bun:test";
import { desktopContract } from "@scrubjay/core";
import { sample } from "@scrubjay/core/sample";
import { memoryEdit, noteEdit } from "./edits.ts";

test("an edited memory keeps everything that wasn't edited", () => {
	const base = {
		...(sample.memories[0] as (typeof sample.memories)[number]),
		about: "Sam",
		applies_when: "Planning",
		valid_from: "2026-03-01",
	};
	const input = desktopContract["memories.save"].input.parse(
		memoryEdit(base, " New words "),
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
