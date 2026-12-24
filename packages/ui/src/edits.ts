import type { DesktopInput, Memory, Note } from "@scrubjay/core";

/** A save replaces the whole thing, so all that wasn't edited is sent back. */
export const memoryEdit = (
	base: Memory,
	statement: string,
): DesktopInput<"memories.save"> => ({
	id: base.id,
	version: base.version,
	kind: base.kind,
	statement: statement.trim(),
	about: base.about ?? undefined,
	project: base.project_id ?? undefined,
	appliesWhen: base.applies_when ?? undefined,
	validFrom: base.valid_from ?? undefined,
});

export const noteEdit = (
	base: Note,
	{ title, body }: { title: string; body: string },
): DesktopInput<"notes.save"> => ({
	id: base.id,
	version: base.version,
	kind: base.kind,
	title: title.trim(),
	body,
	record_id: base.record_id ?? undefined,
	day: base.day ?? undefined,
	project: base.project_id ?? undefined,
});
