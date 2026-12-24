import type { MemoryId, NoteId, RecordId } from "@scrubjay/core";

/** A place in the full window. */
export type Route =
	| { view: "today" | "memory" | "settings" }
	| { view: "record"; id: RecordId }
	| { view: "note"; id: NoteId }
	| { view: "memory"; id: MemoryId };
