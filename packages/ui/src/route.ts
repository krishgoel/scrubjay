import type { MemoryId, NoteId, ProjectId, RecordId } from "@scrubjay/core";

/** A place in the full window. */
export type Route =
	| {
			view: "today" | "meetings" | "conversations";
			/** Narrowed to one project. */
			project?: ProjectId;
	  }
	| {
			view: "memory" | "sources" | "connected" | "settings";
	  }
	| { view: "project"; id: ProjectId }
	| { view: "record"; id: RecordId }
	| { view: "note"; id: NoteId }
	| { view: "memory"; id: MemoryId };
