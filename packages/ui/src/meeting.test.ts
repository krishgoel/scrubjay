import { expect, test } from "bun:test";
import type { Note } from "@scrubjay/core";
import { splitNotes } from "./meeting.tsx";

const note = (kind: Note["kind"], written_by: string) =>
	({ id: `${kind} ${written_by}`, kind, written_by }) as unknown as Note;

test("my notes are the owner's own note; the rest sit under the summary", () => {
	const all = [note("summary", "owner"), note("note", "Claude")];
	const own = note("note", "owner");
	expect(splitNotes([...all, own])).toEqual({ mine: own, others: all });
	expect(splitNotes(all).mine).toBeUndefined();
});
