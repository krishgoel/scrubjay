import type { DesktopInput, Memory, Note } from "@scrubjay/core";
import type { MemoryText } from "./memory-fields.tsx";

/** What a form holds, as a save takes it: an empty field is left out. */
export const memoryInput = ({
	statement,
	kind,
	about,
	project,
	appliesWhen,
}: MemoryText) => ({
	kind,
	statement: statement.trim(),
	about: about.trim() || undefined,
	project: (project || undefined) as
		| NonNullable<Memory["project_id"]>
		| undefined,
	appliesWhen: appliesWhen.trim() || undefined,
});

/** A save replaces the whole thing, so all that wasn't edited is sent back. */
export const memoryEdit = (
	base: Memory,
	text: MemoryText,
): DesktopInput<"memories.save"> => ({
	id: base.id,
	version: base.version,
	...memoryInput(text),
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

/** False when the app asked first and the answer was no. */
export async function unlessDeclined(call: Promise<unknown>) {
	try {
		await call;
		return true;
	} catch (error) {
		if ((error as Error).message === "Cancelled.") return false;
		throw error;
	}
}
