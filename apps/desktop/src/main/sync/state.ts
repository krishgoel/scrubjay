/**
 * What sync remembers on this Mac. Losing it costs time and nothing else,
 * except that every source is paused again.
 */
import { readFileSync } from "node:fs";
import { type SourceKind, sourceKind } from "@scrubjay/core";
import { z } from "zod";
import { writePrivate } from "../files.ts";
import { memory } from "./send.ts";

/** Raise when a parser's output changes, so that unchanged files are read again. */
const PARSERS = 1;

const file = z.object({
	stamp: z.string(),
	memory,
	/** Something in it was not saved: read again when it changes, or on request. */
	failed: z.boolean(),
	/** The reader will not open it: only a change is worth another look. */
	refused: z.boolean().optional(),
	/** Something in it is still to be saved: tried again after a wait. */
	waiting: z.boolean(),
	misplaced: z.int(),
	/** Read again from `at`, whether or not the file has changed. */
	retry: z.object({ gap: z.number(), at: z.number() }).optional(),
});
const source = z.object({
	paused: z.boolean(),
	lastSyncedAt: z.string().nullable(),
	lastError: z.string().nullable(),
	files: z.record(z.string(), file),
	/** Which file supplied each meeting. */
	meetings: z.record(
		z.string(),
		z.object({ from: z.string(), at: z.number() }),
	),
});
const sources = z.partialRecord(sourceKind, source);
const saved = z.object({
	parsers: z.int(),
	accounts: z.record(z.string(), sources),
});

/** What sync knows is by project and account: another project has seen nothing. */
export const accountKey = (project: string, email: string) =>
	JSON.stringify([project, email]);

export type FileState = z.infer<typeof file>;
export type SourceState = z.infer<typeof source>;

function load(path: string): z.infer<typeof saved> {
	try {
		const state = saved.parse(JSON.parse(readFileSync(path, "utf8")));
		if (state.parsers !== PARSERS)
			for (const account of Object.values(state.accounts))
				for (const { files } of Object.values(account))
					for (const known of Object.values(files)) known.stamp = "";
		return { ...state, parsers: PARSERS };
	} catch {
		return { parsers: PARSERS, accounts: {} };
	}
}

/**
 * `built` is the project the app came with. What was saved before projects were
 * recorded is under an email alone, and belongs to it; with none, to nobody.
 */
export function openState(path: string, built: string | null = null) {
	const state = load(path);
	if (built)
		for (const [email, sources] of Object.entries(state.accounts)) {
			if (email.startsWith("[")) continue;
			state.accounts[accountKey(built, email)] ??= sources;
			delete state.accounts[email];
		}
	let writing: Promise<unknown> = Promise.resolve();
	return {
		/** Paused until the owner says otherwise: nothing real leaves before. */
		source(account: string, kind: SourceKind): SourceState {
			state.accounts[account] ??= {};
			const of = state.accounts[account];
			of[kind] ??= {
				paused: true,
				lastSyncedAt: null,
				lastError: null,
				files: {},
				meetings: {},
			};
			return of[kind];
		},
		/** Every account known here, so that a pause is never undone by signing in. */
		pauseAll(kind: SourceKind) {
			for (const account of Object.values(state.accounts)) {
				const known = account[kind];
				if (known) known.paused = true;
			}
		},
		save() {
			const next = writing.then(() =>
				writePrivate(path, JSON.stringify(state)),
			);
			writing = next.catch(() => {});
			return next;
		},
	};
}
