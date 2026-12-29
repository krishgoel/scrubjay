import { z } from "zod";
import { memoryId, noteId, projectId, recordId, runId } from "./ids.ts";
import {
	about,
	appliesWhen,
	evidence,
	memory,
	memoryKind,
	memoryStatus,
	memoryVersion,
	statement,
	version,
	writtenBy,
} from "./memory.ts";
import { note, noteKind, noteTitle, noteVersion } from "./notes.ts";
import {
	httpUrl,
	pageCursor,
	project,
	record,
	recordKind,
	recordWithParts,
	sourceKind,
	timestamp,
} from "./records.ts";
import { importReport } from "./source.ts";
import { tools, writeNoteInput } from "./tools.ts";

const call = <Input extends z.ZodType, Output extends z.ZodType>(
	input: Input,
	output: Output,
) => ({ input, output });

const none = z.strictObject({});
const cursor = pageCursor.optional();
/** An opaque id the main process handed out. */
const handle = z.string().max(200);
const nextCursor = z.string().nullable();

const authState = z.strictObject({
	signedIn: z.boolean(),
	email: z.string().nullable(),
});
const settings = z.strictObject({
	openAtLogin: z.boolean(),
	/** Electron accelerator that opens search from anywhere. */
	searchShortcut: z.string().max(50).nullable(),
});
export const source = z.strictObject({
	kind: sourceKind,
	paused: z.boolean(),
	lastSyncedAt: timestamp.nullable(),
	lastError: z.string().max(500).nullable(),
});
export const sourceSummary = z.strictObject({
	kind: sourceKind,
	/** When a record was last added, or its messages changed. */
	lastArrivedAt: timestamp,
	/** When the newest meeting or chat happened. */
	newestAt: timestamp,
	newToday: z.int().min(0),
});
export const run = z.strictObject({
	id: runId,
	actor: z.string(),
	status: z.enum(["open", "done", "undone"]),
	startedAt: timestamp,
	finishedAt: timestamp.nullable(),
});
/**
 * A meeting or chat when it happened, or a change to a memory or a note. `by`
 * is as `written_by`; a change carries the statement or title of today.
 */
export const activityEntry = z.discriminatedUnion("type", [
	record
		.pick({
			kind: true,
			title: true,
			source: true,
			started_at: true,
			ended_at: true,
		})
		.extend({ type: z.literal("record"), at: timestamp, id: recordId }),
	z.strictObject({
		type: z.literal("memory"),
		at: timestamp,
		id: memoryId,
		statement,
		what: z.enum([
			"added",
			"edited",
			"suggested",
			"approved",
			"withdrawn",
			"restored",
		]),
		by: writtenBy,
	}),
	z.strictObject({
		type: z.literal("note"),
		at: timestamp,
		id: noteId,
		title: noteTitle,
		what: z.enum(["added", "edited"]),
		by: writtenBy,
		record_id: recordId.nullable(),
	}),
]);
const memoryFull = z.strictObject({
	memory: memory.extend({
		evidence: z.array(evidence),
		history: z.array(memoryVersion),
	}),
});
const memoryResult = z.strictObject({ memory });
const memoryRef = z.strictObject({ id: memoryId, version });
const connectRequest = z.strictObject({
	requestId: handle,
	clientName: z.string(),
	/** Where the browser goes after approval. The user must see this. */
	redirectTo: z.url(),
});
const requestRef = connectRequest.pick({ requestId: true });
const askRef = z.strictObject({ askId: handle });
const clientRef = z.strictObject({ clientId: handle });
/** Plain sentences main chose, each to be read after its number. */
const tallies = z.array(
	z.strictObject({ reason: z.string().max(200), count: z.int().min(1) }),
);
/** What an export holds, before any of it is saved. */
const importPreview = z.strictObject({
	id: handle,
	kind: z.enum(["chatgpt", "claude", "grok"]),
	zips: z.int().min(1),
	chats: z.int().min(0),
	from: timestamp.nullable(),
	to: timestamp.nullable(),
	leftOut: tallies,
	failed: tallies,
});
/** An AI tool whose instruction file Scrubjay can add itself to. */
const instructionsRef = z.strictObject({
	target: z.enum(["claude_code", "codex"]),
});

/** Everything the window may ask of the main process. Nothing else is allowed. */
export const desktopContract = {
	"auth.state": call(none, authState),
	"auth.signIn": call(none, authState),
	"auth.cancel": call(none, none),
	"auth.signOut": call(none, none),
	// The Supabase project: the build's own, or the one the owner typed in.
	"server.state": call(
		none,
		z.strictObject({
			from: z.enum(["build", "owner"]).nullable(),
			host: z.string().nullable(),
		}),
	),
	"server.save": call(
		z.strictObject({ url: z.string().max(200), key: z.string().max(200) }),
		none,
	),
	"server.forget": call(none, none),
	"timeline.list": call(
		z.strictObject({
			cursor,
			kind: recordKind.optional(),
			project: projectId.optional(),
			source: sourceKind.optional(),
		}),
		z.strictObject({ records: z.array(record), nextCursor }),
	),
	"record.get": call(
		z.strictObject({ id: recordId }),
		// `notes` and `memories` are the ones linked to this record.
		z.strictObject({
			// `imported_title` is the source's title while `title` is the owner's.
			record: recordWithParts.extend({
				version,
				imported_title: record.shape.title.nullable(),
				project_by_owner: z.boolean(),
			}),
			// `created_by` wrote the first version, which later edits don't change.
			notes: z.array(note.extend({ created_by: z.string() })),
			memories: z.array(memory),
		}),
	),
	"activity.list": call(
		// With a source, only its meetings and chats: memories and notes have none.
		z.strictObject({
			cursor,
			project: projectId.optional(),
			source: sourceKind.optional(),
		}),
		z.strictObject({ entries: z.array(activityEntry), nextCursor }),
	),
	// An empty title is the source's again. `project`: an id sets it, "" is none, left
	// out the source decides, so the owner's choice is sent with every save.
	"record.save": call(
		z.strictObject({
			id: recordId,
			version,
			title: record.shape.title,
			project: z.union([projectId, z.literal("")]).optional(),
		}),
		z.strictObject({ id: recordId, version }),
	),
	"search.query": call(tools.search.input, tools.search.output),
	"notes.list": call(
		z.strictObject({
			cursor,
			kind: noteKind.optional(),
			project: projectId.optional(),
		}),
		z.strictObject({ notes: z.array(note), nextCursor }),
	),
	"notes.get": call(
		z.strictObject({ id: noteId }),
		z.strictObject({
			note: note.extend({ history: z.array(noteVersion) }),
		}),
	),
	"notes.save": call(writeNoteInput, z.strictObject({ note })),
	"memories.list": call(
		z.strictObject({
			cursor,
			kind: memoryKind.optional(),
			status: memoryStatus.optional(),
			project: projectId.optional(),
		}),
		z.strictObject({ memories: z.array(memory), nextCursor }),
	),
	"memories.get": call(z.strictObject({ id: memoryId }), memoryFull),
	"memories.save": call(
		z
			.strictObject({
				id: memoryId.optional(),
				version: version.optional(),
				kind: memoryKind,
				statement,
				about: about.optional(),
				project: projectId.optional(),
				appliesWhen: appliesWhen.optional(),
				validFrom: z.iso.date().optional(),
			})
			.refine((input) => !input.id === !input.version, {
				path: ["version"],
				error: "To edit, send both id and version; to create, neither.",
			}),
		memoryResult,
	),
	"memories.withdraw": call(memoryRef, memoryResult),
	"memories.restore": call(
		memoryRef.extend({ toVersion: version }),
		memoryResult,
	),
	// The main process confirms natively, so a compromised window can't forget alone.
	"memories.forget": call(memoryRef, none),
	"memories.approve": call(memoryRef, memoryResult),
	"runs.list": call(
		z.strictObject({ cursor }),
		z.strictObject({ runs: z.array(run), nextCursor }),
	),
	"runs.undo": call(z.strictObject({ id: runId }), none),
	"projects.list": call(none, z.strictObject({ projects: z.array(project) })),
	"projects.save": call(
		project.partial({ id: true }),
		z.strictObject({ project }),
	),
	"sources.list": call(none, z.strictObject({ sources: z.array(source) })),
	// From the server, without the routine's own chats. A source with none is left out.
	"sources.summary": call(
		// `today` is when the owner's day started, as the server has no time zone.
		z.strictObject({ today: timestamp }),
		z.strictObject({ sources: z.array(sourceSummary) }),
	),
	"sources.sync": call(z.strictObject({ kind: sourceKind }), none),
	"sources.pause": call(source.pick({ kind: true, paused: true }), none),
	// The main process picks the file, so the window never names a path.
	"sources.chooseImport": call(
		none,
		z.strictObject({ preview: importPreview.nullable() }),
	),
	// Confirmed natively.
	"sources.importFile": call(
		z.strictObject({ id: handle }),
		z.strictObject({
			report: importReport,
			/** Long chats saved with a message after ones it belongs before. */
			misplaced: z.int().min(1).optional(),
		}),
	),
	"sources.cancelImport": call(none, none),
	"connect.info": call(none, z.strictObject({ serverUrl: httpUrl })),
	"connect.list": call(
		none,
		z.strictObject({
			requests: z.array(connectRequest),
			clients: z.array(
				clientRef.extend({
					name: z.string(),
					connectedAt: timestamp.nullable().optional(),
					firstCallAt: timestamp.nullable(),
					lastCallAt: timestamp.nullable(),
				}),
			),
		}),
	),
	// The main process confirms natively, so a compromised window can't approve alone.
	"connect.approve": call(requestRef, none),
	"connect.deny": call(requestRef, none),
	"connect.revoke": call(clientRef, none),
	"connect.previewInstructions": call(
		instructionsRef,
		// `file` is for display; the window never names a path.
		z.strictObject({ file: z.string(), before: z.string(), after: z.string() }),
	),
	// Confirmed natively. The main process writes its own text; the window sends none.
	"connect.applyInstructions": call(instructionsRef, none),
	"ask.start": call(
		z.strictObject({ question: z.string().min(1).max(10_000) }),
		askRef,
	),
	"ask.cancel": call(askRef, none),
	"settings.get": call(none, settings),
	"settings.save": call(settings, settings),
	"app.openWindow": call(none, none),
} as const;

/** What the main process pushes to the window. */
export const desktopEvents = {
	"auth.changed": authState,
	"sync.progress": z.strictObject({
		kind: sourceKind,
		read: z.int().min(0),
		done: z.boolean(),
	}),
	"ask.delta": askRef.extend({ text: z.string() }),
	"ask.done": askRef.extend({ error: z.string().nullable() }),
	"connect.requested": connectRequest,
	"data.changed": none,
} as const;

export type DesktopCall = keyof typeof desktopContract;
export type DesktopInput<Name extends DesktopCall> = z.infer<
	(typeof desktopContract)[Name]["input"]
>;
export type DesktopOutput<Name extends DesktopCall> = z.infer<
	(typeof desktopContract)[Name]["output"]
>;
export type DesktopEvent<Name extends keyof typeof desktopEvents> = z.infer<
	(typeof desktopEvents)[Name]
>;
