import {
	formatPartId,
	memoryId,
	noteId,
	recordId,
	runId,
	timestamp,
} from "@scrubjay/core";
import { z } from "zod";
import { type Handlers, UserError } from "../bridge.ts";
import {
	after,
	decodeCursor,
	encodeCursor,
	type Library,
	type Row,
	type Table,
} from "./database.ts";

const PAGE = 50;

type Input<Name extends keyof Handlers> = Parameters<
	NonNullable<Handlers[Name]>
>[0];

// Columns by name: core refuses a row with anything extra.
const RECORD =
	"id,kind,origin,title,project_id,url,participants,started_at,ended_at,sources(kind)";
const PART = "id,speaker,role,said_at,text";
export const NOTE =
	"id,kind,title,body,day,record_id,project_id,version,written_by,created_at,updated_at";
const NOTE_VERSION = "version,title,body,written_by,run_id,created_at";
const FIELDS =
	"kind,statement,about,project_id,applies_when,basis,status,valid_from,version,written_by";
export const MEMORY = `id,${FIELDS},created_at,updated_at`;
const MEMORY_VERSION = `memory_id,${FIELDS},reason,run_id,created_at`;
const EVIDENCE = "record_id,part_id,quote,version,reported_at,reported_by";

const is = (schema: z.ZodType) => (value: unknown) =>
	schema.safeParse(value).success;

const source = ({ sources, ...row }: Row) => ({
	...row,
	source: (sources as Row | null)?.kind,
});

// Postgres drops a fraction's trailing zeros, so pad it before comparing as text.
const sortable = (time: unknown) =>
	String(time).replace(
		/(\.\d+)?\+/,
		(_, fraction = ".") => `${fraction.padEnd(7, "0")}+`,
	);
const newestFirst = (a: Row, b: Row) =>
	`${sortable(b.updated_at)} ${b.id}`.localeCompare(
		`${sortable(a.updated_at)} ${a.id}`,
	);
const inOrder = (a: Row, b: Row) =>
	(a.position as number) - (b.position as number) ||
	(a.id as number) - (b.id as number);

export function reads(library: Library): Handlers {
	/**
	 * Rows in key order, continuing from the last key until a page comes back empty:
	 * a server may give fewer than asked, and an offset would shift if rows changed.
	 */
	async function walk(
		table: Table,
		params: Record<string, string>,
		key: readonly string[],
		direction: "gt" | "lt",
		{ from = {}, enough = Number.POSITIVE_INFINITY } = {},
	) {
		const rows: Row[] = [];
		const way = direction === "gt" ? "asc" : "desc";
		let next: Record<string, string> = from;
		while (rows.length < enough) {
			const page = await library.select(table, {
				...params,
				...next,
				order: key.map((column) => `${column}.${way}`).join(),
				...(Number.isFinite(enough)
					? { limit: String(enough - rows.length) }
					: {}),
			});
			const last = page.at(-1);
			if (!last) break;
			rows.push(...page);
			const values = key.map((column) => last[column] as string | number);
			const moved = after(key, values, direction);
			// Or a server that ignores the filter would be read forever.
			if (JSON.stringify(moved) === JSON.stringify(next))
				throw new Error("The read didn't move.");
			next = moved;
		}
		return rows;
	}

	/**
	 * Every match. It walks a column that never changes; sort the result afterwards.
	 */
	const all = (table: Table, params: Record<string, string>, column = "id") =>
		walk(table, params, [column], "gt");

	async function one(table: Table, params: Record<string, string>) {
		const [row] = await library.select(table, params);
		if (!row) throw new UserError("That isn't in your library.");
		return row;
	}

	/** A page, newest first by a time or day column, then id. */
	async function list(
		table: Table,
		query: Record<string, string>,
		cursor: string | undefined,
		by: {
			tag: string;
			column: string;
			value: z.ZodType;
			id: z.ZodType;
		},
	) {
		const key = [by.column, "id"];
		const from =
			cursor === undefined
				? {}
				: after(
						key,
						decodeCursor(cursor, by.tag, [is(by.value), is(by.id)]),
						"lt",
					);
		const found = await walk(table, query, key, "lt", {
			from,
			enough: PAGE + 1,
		});
		const rows = found.slice(0, PAGE);
		const last = rows.at(-1);
		return {
			rows,
			nextCursor:
				found.length > PAGE && last
					? encodeCursor([by.tag, last[by.column], last.id])
					: null,
		};
	}

	const only = (filters: Record<string, string | undefined>) =>
		Object.fromEntries(
			Object.entries(filters).flatMap(([column, value]) =>
				value === undefined ? [] : [[column, `eq.${value}`]],
			),
		);

	// Notes that a later import replaced stay stored but aren't shown.
	const current = { superseded_at: "is.null" };

	const handlers = {
		"timeline.list": async ({ cursor, kind, project }) => {
			const { rows, nextCursor } = await list(
				"records",
				{ select: RECORD, ...only({ kind, project_id: project }) },
				cursor,
				{
					tag: "timeline",
					column: "started_at",
					value: timestamp,
					id: recordId,
				},
			);
			return { records: rows.map(source), nextCursor };
		},
		"record.get": async ({ id }) => {
			const [record, parts, notes, proof] = await Promise.all([
				one("records", { select: RECORD, id: `eq.${id}` }),
				all("parts", {
					select: `position,${PART}`,
					record_id: `eq.${id}`,
					superseded_at: "is.null",
				}),
				all("notes", {
					...current,
					select: NOTE,
					record_id: `eq.${id}`,
				}),
				all("memory_evidence", {
					select: `id,version,memory:memories(${MEMORY})`,
					record_id: `eq.${id}`,
				}),
			]);
			// Proof of an earlier wording doesn't link today's memory to this record.
			const memories = new Map(
				proof.flatMap(({ version, memory }) => {
					const row = memory as Row | null;
					return row && row.version === version ? [[row.id, row]] : [];
				}),
			);
			return {
				record: {
					...source(record),
					parts: parts.sort(inOrder).map((part) => ({
						part_id: formatPartId(part.id as number),
						speaker: part.speaker ?? part.role,
						at: part.said_at,
						text: part.text,
					})),
				},
				notes: notes.sort(newestFirst),
				memories: [...memories.values()],
			};
		},
		"search.query": (input) => library.call("search", { input }),
		"notes.list": async ({ cursor, kind, project }) => {
			const { rows, nextCursor } = await list(
				"notes",
				{ ...current, select: NOTE, ...only({ kind, project_id: project }) },
				cursor,
				kind === "daily"
					? { tag: "daily", column: "day", value: z.iso.date(), id: noteId }
					: {
							tag: "notes",
							column: "updated_at",
							value: timestamp,
							id: noteId,
						},
			);
			return { notes: rows, nextCursor };
		},
		"notes.get": async ({ id }) => {
			const [note, history] = await Promise.all([
				one("notes", { ...current, select: NOTE, id: `eq.${id}` }),
				all(
					"note_versions",
					{ select: NOTE_VERSION, note_id: `eq.${id}` },
					"version",
				),
			]);
			return { note: { ...note, history } };
		},
		"memories.list": async ({ cursor, kind, status, project }) => {
			const { rows, nextCursor } = await list(
				"memories",
				{ select: MEMORY, ...only({ kind, status, project_id: project }) },
				cursor,
				{
					tag: "memories",
					column: "updated_at",
					value: timestamp,
					id: memoryId,
				},
			);
			return { memories: rows, nextCursor };
		},
		"memories.get": async ({ id }) => {
			const [memory, evidence, versions] = await Promise.all([
				one("memories", { select: MEMORY, id: `eq.${id}` }),
				all("memory_evidence", {
					select: `id,${EVIDENCE}`,
					memory_id: `eq.${id}`,
				}),
				all(
					"memory_versions",
					{ select: MEMORY_VERSION, memory_id: `eq.${id}` },
					"version",
				),
			]);
			return {
				memory: {
					...memory,
					evidence: evidence.map(({ id: _, ...row }) => ({
						...row,
						part_id:
							row.part_id === null ? null : formatPartId(row.part_id as number),
					})),
					history: versions.map(({ memory_id, ...row }) => ({
						id: memory_id,
						...row,
					})),
				},
			};
		},
		"runs.list": async ({ cursor }) => {
			const { rows, nextCursor } = await list(
				"runs",
				{ select: "id,actor,status,started_at,finished_at" },
				cursor,
				{ tag: "runs", column: "started_at", value: timestamp, id: runId },
			);
			const runs = rows.map(({ started_at, finished_at, ...row }) => ({
				...row,
				startedAt: started_at,
				finishedAt: finished_at,
			}));
			return { runs, nextCursor };
		},
		"projects.list": async () => ({
			projects: (await all("projects", { select: "id,name,folders" })).sort(
				(a, b) => String(a.name).localeCompare(String(b.name)),
			),
		}),
	} satisfies { [Name in keyof Handlers]: (input: Input<Name>) => unknown };
	// The rows are unchecked here; the bridge checks every answer against core.
	return handlers as unknown as Handlers;
}
