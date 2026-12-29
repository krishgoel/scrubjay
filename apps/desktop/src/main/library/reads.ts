import {
	activityEntry,
	evidence as evidenceShape,
	formatPartId,
	memoryId,
	memory as memoryShape,
	memoryVersion,
	noteId,
	note as noteShape,
	noteVersion,
	project as projectShape,
	recordId,
	recordPart,
	record as recordShape,
	run,
	runId,
	sourceSummary,
	tools,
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

// A time or a day as Postgres writes one, however far off: the row at the end of
// a page may be one that can't be shown.
const when = z.string().regex(/^(-?infinity|[0-9T:.+-]{10,40}( BC)?)$/);

/**
 * Rows that aren't as core expects are left out, so one of them can't empty a
 * list. The log gets their kind and number, never what was in them.
 */
function usable<Item>(kind: string, shape: z.ZodType, rows: Item[]) {
	const good = rows.filter((row) => shape.safeParse(row).success);
	const left = rows.length - good.length;
	if (left) console.error(`${kind}: ${left} left out`);
	return good;
}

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

/**
 * A chat imported later half first has positions out of time order, so its
 * timed lines are put by time into the places they hold. Untimed ones stay.
 */
function byTime(parts: Row[]) {
	const timed = parts.filter((part) => part.said_at !== null);
	// Sorting keeps position order between equal times.
	timed.sort((a, b) => sortable(a.said_at).localeCompare(sortable(b.said_at)));
	let next = 0;
	return parts.map((part) =>
		part.said_at === null ? part : (timed[next++] as Row),
	);
}

/**
 * Rows in key order, continuing from the last key until a page comes back empty:
 * a server may give fewer than asked, and an offset would shift if rows changed.
 */
export async function walk(
	library: Library,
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
		// Spreading a very large page into `push` overflows the stack.
		for (const row of page) rows.push(row);
		const values = key.map((column) => last[column] as string | number);
		const moved = after(key, values, direction);
		// Or a server that ignores the filter would be read forever.
		if (JSON.stringify(moved) === JSON.stringify(next))
			throw new Error("The read didn't move.");
		next = moved;
	}
	return rows;
}

export function reads(library: Library): Handlers {
	/**
	 * Every match. It walks a column that never changes; sort the result afterwards.
	 */
	const all = (table: Table, params: Record<string, string>, column = "id") =>
		walk(library, table, params, [column], "gt");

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
		by: { tag: string; column: string; value: z.ZodType; id: z.ZodType },
		kind: string,
		shape: z.ZodType,
		item: (row: Row) => object = (row) => row,
	) {
		const key = [by.column, "id"];
		let from =
			cursor === undefined
				? {}
				: after(
						key,
						decodeCursor(cursor, by.tag, [is(by.value), is(by.id)]),
						"lt",
					);
		for (;;) {
			const found = await walk(library, table, query, key, "lt", {
				from,
				enough: PAGE + 1,
			});
			const page = found.slice(0, PAGE);
			const last = found.length > PAGE ? page.at(-1) : undefined;
			const values = last && [last[by.column] as string, last.id as string];
			const rows = usable(kind, shape, page.map(item));
			// A screen takes an empty page for the end, so go on until one shows.
			if (rows.length || !values)
				return {
					rows,
					nextCursor: values ? encodeCursor([by.tag, ...values]) : null,
				};
			const next = after(key, values, "lt");
			if (JSON.stringify(next) === JSON.stringify(from))
				throw new Error("The read didn't move.");
			from = next;
		}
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
		"timeline.list": async ({ cursor, kind, project, source: from }) => {
			const sourceId =
				from &&
				((await all("sources", { select: "id", kind: `eq.${from}` }))[0]?.id as
					| string
					| undefined);
			if (from && !sourceId) return { records: [], nextCursor: null };
			const { rows, nextCursor } = await list(
				"records",
				{
					select: RECORD,
					...only({ kind, project_id: project, source_id: sourceId }),
				},
				cursor,
				{
					tag: "timeline",
					column: "started_at",
					value: when,
					id: recordId,
				},
				"record",
				recordShape,
				source,
			);
			return { records: rows, nextCursor };
		},
		"record.get": async ({ id }) => {
			const [record, parts, notes, proof] = await Promise.all([
				one("records", {
					select: `${RECORD},version,imported_title,project_by_owner`,
					id: `eq.${id}`,
				}),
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
			const first = notes.length
				? await all(
						"note_versions",
						{
							select: "note_id,written_by",
							version: "eq.1",
							and: `(note_id.in.(${notes.map((note) => note.id).join()}))`,
						},
						"note_id",
					)
				: [];
			const createdBy = <Item extends { id: unknown; written_by: unknown }>(
				note: Item,
			) => ({
				...note,
				created_by:
					first.find((version) => version.note_id === note.id)?.written_by ??
					note.written_by,
			});
			// Proof of an earlier wording doesn't link today's memory to this record.
			const memories = new Map(
				proof.flatMap(({ version, memory }) => {
					const row = memory as Row | null;
					// A replaced memory has a newer one saying what's true now.
					return row && row.version === version && row.status !== "replaced"
						? [[row.id, row]]
						: [];
				}),
			);
			return {
				record: {
					...source(record),
					parts: usable(
						"part",
						recordPart,
						(record.kind === "conversation"
							? byTime(parts.sort(inOrder))
							: parts.sort(inOrder)
						).map((part) => ({
							part_id: formatPartId(part.id as number),
							speaker: part.speaker ?? part.role,
							at: part.said_at,
							text: part.text,
						})),
					),
				},
				notes: usable("note", noteShape, notes.sort(newestFirst)).map((note) =>
					createdBy(note as Row & { id: unknown; written_by: unknown }),
				),
				memories: usable("memory", memoryShape, [...memories.values()]),
			};
		},
		"activity.list": async (input) => {
			// The database pages it, and checks the cursor it made.
			const found = (await library.call("activity", { input })) as {
				entries: unknown[];
				next_cursor: string | null;
			};
			return {
				entries: usable("activity", activityEntry, found.entries),
				nextCursor: found.next_cursor,
			};
		},
		"sources.summary": async (input) => {
			const found = (await library.call("sources_summary", { input })) as {
				sources: Record<string, unknown>[];
			};
			return {
				sources: usable(
					"source",
					sourceSummary,
					found.sources.map((row) => ({
						kind: row.kind,
						lastArrivedAt: row.last_arrived_at,
						newestAt: row.newest_at,
						newToday: row.new_today,
					})),
				),
			};
		},
		"search.query": async (input) => {
			const found = (await library.call("search", { input })) as {
				results: unknown[];
			};
			const shape = tools.search.output.shape.results.element;
			return { results: usable("result", shape, found.results) };
		},
		"notes.list": async ({ cursor, kind, project }) => {
			const { rows, nextCursor } = await list(
				"notes",
				{
					...current,
					select: NOTE,
					...only({ kind, project_id: project }),
					// With no kind asked for, this is the Notes list: what belongs to a
					// meeting or chat is shown with it instead.
					...(kind === undefined && {
						kind: "neq.summary",
						record_id: "is.null",
					}),
				},
				cursor,
				kind === "daily"
					? { tag: "daily", column: "day", value: when, id: noteId }
					: {
							tag: "notes",
							column: "updated_at",
							value: when,
							id: noteId,
						},
				"note",
				noteShape,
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
			return {
				note: { ...note, history: usable("version", noteVersion, history) },
			};
		},
		"memories.list": async ({ cursor, kind, status, project }) => {
			const { rows, nextCursor } = await list(
				"memories",
				{ select: MEMORY, ...only({ kind, status, project_id: project }) },
				cursor,
				{
					tag: "memories",
					column: "updated_at",
					value: when,
					id: memoryId,
				},
				"memory",
				memoryShape,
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
					evidence: usable(
						"evidence",
						evidenceShape,
						evidence.map(({ id: _, ...row }) => ({
							...row,
							part_id:
								row.part_id === null
									? null
									: formatPartId(row.part_id as number),
						})),
					),
					history: usable(
						"version",
						memoryVersion,
						versions.map(({ memory_id, ...row }) => ({
							id: memory_id,
							...row,
						})),
					),
				},
			};
		},
		"runs.list": async ({ cursor }) => {
			const { rows, nextCursor } = await list(
				"runs",
				{ select: "id,actor,status,started_at,finished_at" },
				cursor,
				{ tag: "runs", column: "started_at", value: when, id: runId },
				"run",
				run,
				({ started_at, finished_at, ...row }) => ({
					...row,
					startedAt: started_at,
					finishedAt: finished_at,
				}),
			);
			return { runs: rows, nextCursor };
		},
		"projects.list": async () => {
			const rows = await all("projects", { select: "id,name,folders" });
			const projects = usable("project", projectShape, rows);
			projects.sort((a, b) => String(a.name).localeCompare(String(b.name)));
			return { projects };
		},
	} satisfies { [Name in keyof Handlers]: (input: Input<Name>) => unknown };
	// The rows are unchecked here; the bridge checks every answer against core.
	return handlers as unknown as Handlers;
}
