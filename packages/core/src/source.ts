import { z } from "zod";
import type { ImportedNote } from "./notes.ts";
import type { ImportedRecord, SourceKind } from "./records.ts";

export type SourceEvent =
	| { type: "record"; record: ImportedRecord }
	| { type: "note"; note: ImportedNote }
	/** A message type the parser does not recognise. */
	| { type: "unknown"; what: string }
	/** `reason` never includes content. */
	| { type: "failed"; externalId?: string; reason: string };

/** A source imported from files. `parse` is pure. */
export interface FileSource<Input> {
	kind: SourceKind;
	detect(names: string[]): boolean;
	parse(input: Input): Iterable<SourceEvent> | AsyncIterable<SourceEvent>;
}

/** The part of an MCP client a source needs; the app supplies the network. */
export interface ToolClient {
	listTools(): Promise<{ name: string }[]>;
	callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

/** The stored `sources.bookmark`; null before the first sync. */
export type Bookmark = Record<string, unknown> | null;

export interface PollSource {
	kind: SourceKind;
	/**
	 * Returns the bookmark to store once everything yielded has been saved. Not
	 * sooner: the remote lists newest first, so moving it early could skip
	 * meetings after an interruption.
	 */
	poll(
		client: ToolClient,
		bookmark: Bookmark,
	): AsyncGenerator<SourceEvent, Bookmark>;
}

const count = z.int().min(0);

export const importReport = z.strictObject({
	read: count,
	added: count,
	updated: count,
	unchanged: count,
	failed: count,
	notes: count,
	/** Occurrences of each unrecognised message type. */
	unknown: z.record(z.string(), count),
});
export type ImportReport = z.infer<typeof importReport>;

export function describeReport(report: ImportReport): string {
	const n = (value: number) => value.toLocaleString("en-US");
	const s = (value: number) => (value === 1 ? "" : "s");
	const types = Object.keys(report.unknown).length;
	const notes = report.notes
		? `, ${n(report.notes)} note${s(report.notes)}`
		: "";
	return `${n(report.read)} chat${s(report.read)} read, ${n(report.added)} new, ${n(report.updated)} updated, ${n(report.failed)} failed, ${n(types)} unknown message type${s(types)}${notes}.`;
}
