/**
 * What sync remembers on this Mac. Losing it costs time and nothing else,
 * except that every source is paused again.
 */
import { readFileSync } from "node:fs";
import { type SourceKind, sourceKind } from "@scrubjay/core";
import { z } from "zod";
import { writePrivate } from "../files.ts";

/** Raise when a parser's output changes, so that unchanged files are read again. */
const PARSERS = 1;

const file = z.object({
	stamp: z.string(),
	memory: z.object({
		records: z.record(
			z.string(),
			z.object({
				digest: z.string(),
				parts: z.record(z.string(), z.string()).optional(),
			}),
		),
		notes: z.string().optional(),
	}),
	/** Something in it was not saved: read again when it changes, or on request. */
	failed: z.boolean(),
	misplaced: z.int(),
	/** Set when the failure may not be the file's: try again from `at`. */
	retry: z.object({ gap: z.number(), at: z.number() }).optional(),
});
const source = z.object({
	paused: z.boolean(),
	lastSyncedAt: z.string().nullable(),
	lastError: z.string().nullable(),
	files: z.record(z.string(), file),
});
const saved = z.object({
	parsers: z.int(),
	sources: z.partialRecord(sourceKind, source),
});

export type FileState = z.infer<typeof file>;
export type SourceState = z.infer<typeof source>;

function load(path: string): z.infer<typeof saved> {
	try {
		const state = saved.parse(JSON.parse(readFileSync(path, "utf8")));
		if (state.parsers !== PARSERS)
			for (const { files } of Object.values(state.sources))
				for (const known of Object.values(files)) known.stamp = "";
		return { ...state, parsers: PARSERS };
	} catch {
		return { parsers: PARSERS, sources: {} };
	}
}

export function openState(path: string) {
	const state = load(path);
	let writing: Promise<unknown> = Promise.resolve();
	return {
		/** Paused until the owner says otherwise: nothing real leaves before. */
		source(kind: SourceKind): SourceState {
			state.sources[kind] ??= {
				paused: true,
				lastSyncedAt: null,
				lastError: null,
				files: {},
			};
			return state.sources[kind];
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
