import { expect, test } from "bun:test";
import type { Note } from "@scrubjay/core";
import { splitNotes } from "./meeting.tsx";

const note = (
	kind: Note["kind"],
	created_by: string,
	written_by = created_by,
) =>
	({
		id: `${kind} ${created_by}`,
		kind,
		created_by,
		written_by,
	}) as unknown as Note & {
		created_by: string;
	};

test("my notes are the owner's own note; the rest sit under the summary", () => {
	const all = [note("summary", "owner"), note("note", "Claude")];
	// An AI editing it doesn't make it the AI's.
	const own = note("note", "owner", "Claude");
	expect(splitNotes([...all, own])).toEqual({ mine: own, others: all });
	expect(splitNotes(all).mine).toBeUndefined();
});
