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
} from "./memory.ts";
import { note, noteKind, noteVersion } from "./notes.ts";
import {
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
const cursor = z.string().optional();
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
export const run = z.strictObject({
	id: runId,
	actor: z.string(),
	status: z.enum(["open", "done", "undone"]),
	startedAt: timestamp,
	finishedAt: timestamp.nullable(),
});
const memoryFull = z.strictObject({
	memory: memory.extend({
		evidence: z.array(evidence),
		history: z.array(memoryVersion),
	}),
});
const memoryResult = z.strictObject({ memory });
const memoryRef = z.strictObject({ id: memoryId, version });
const connectRequest = z.strictObject({
	requestId: z.string(),
	clientName: z.string(),
	/** Where the browser goes after approval. The user must see this. */
	redirectTo: z.url(),
});
const requestRef = connectRequest.pick({ requestId: true });
const askRef = z.strictObject({ askId: z.string() });

/** Everything the window may ask of the main process. Nothing else is allowed. */
export const desktopContract = {
	"auth.state": call(none, authState),
	"auth.signIn": call(none, authState),
	"auth.cancel": call(none, none),
	"auth.signOut": call(none, none),
	"timeline.list": call(
		z.strictObject({
			cursor,
			kind: recordKind.optional(),
			project: projectId.optional(),
		}),
		z.strictObject({ records: z.array(record), nextCursor }),
	),
	"record.get": call(
		z.strictObject({ id: recordId }),
		z.strictObject({ record: recordWithParts }),
	),
	"search.query": call(tools.search.input, tools.search.output),
	"notes.list": call(
		z.strictObject({ cursor, kind: noteKind.optional() }),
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
	"memories.restore": call(memoryRef, memoryResult),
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
	"sources.sync": call(z.strictObject({ kind: sourceKind }), none),
	"sources.pause": call(source.pick({ kind: true, paused: true }), none),
	// The main process picks the file, so the window never names a path.
	"sources.importFile": call(
		none,
		z.strictObject({ report: importReport.nullable() }),
	),
	"connect.list": call(
		none,
		z.strictObject({
			requests: z.array(connectRequest),
			clients: z.array(
				z.strictObject({ clientId: z.string(), name: z.string() }),
			),
		}),
	),
	"connect.approve": call(requestRef, none),
	"connect.deny": call(requestRef, none),
	"connect.revoke": call(z.strictObject({ clientId: z.string() }), none),
	"ask.start": call(z.strictObject({ question: z.string().min(1) }), askRef),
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
