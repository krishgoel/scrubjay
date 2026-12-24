// The client over core's invented data, for the dev page only.
import type { DesktopCall, DesktopInput, DesktopOutput } from "@scrubjay/core";
import { sample } from "@scrubjay/core/sample";
import type { Client } from "../src/client.ts";

export type SampleState = "ready" | "empty" | "loading" | "error";

type Handlers = {
	[Name in DesktopCall]?: (input: DesktopInput<Name>) => DesktopOutput<Name>;
};

const PAGE = 100;

/** The sample records, followed by as many older invented ones as `rows` asks for. */
function timeline(rows: number) {
	const base = [...sample.records].sort(
		(a, b) => Date.parse(b.started_at) - Date.parse(a.started_at),
	);
	const oldest = Date.parse("2026-03-01T12:00:00Z");
	const extra = Array.from({ length: rows }, (_, i) => {
		const from = base[i % base.length] as (typeof base)[number];
		return {
			...from,
			id: `rec_${(1000 + i).toString(16).padStart(12, "0")}` as typeof from.id,
			title: `${from.title} ${i + 1}`,
			started_at: new Date(oldest - i * 3_600_000).toISOString(),
			ended_at: null,
		};
	});
	return [...base, ...extra];
}

function handlers(empty: boolean, rows: number): Handlers {
	const records = empty ? [] : timeline(rows);
	const memories = empty ? [] : sample.memories;
	const notes = empty ? [] : sample.notes;
	return {
		"timeline.list": ({ cursor, kind, project }) => {
			const matching = records.filter(
				(r) =>
					(!kind || r.kind === kind) && (!project || r.project_id === project),
			);
			const from = Number(cursor ?? 0);
			return {
				records: matching
					.slice(from, from + PAGE)
					.map(({ parts: _, ...record }) => record),
				nextCursor: from + PAGE < matching.length ? String(from + PAGE) : null,
			};
		},
		"projects.list": () => ({ projects: empty ? [] : sample.projects }),
		"notes.list": ({ kind }) => ({
			notes: notes
				.filter((note) => !kind || note.kind === kind)
				.map(({ history: _, ...note }) => note),
			nextCursor: null,
		}),
		"memories.list": ({ status }) => ({
			memories: memories
				.filter((memory) => !status || memory.status === status)
				.map(({ evidence: _, history: __, ...memory }) => memory),
			nextCursor: null,
		}),
		"sources.list": () => ({ sources: empty ? [] : sample.sources }),
		"search.query": ({ query, limit }) => ({
			results: records
				.filter((r) => r.title.toLowerCase().includes(query.toLowerCase()))
				.slice(0, limit)
				.map((r) => ({
					id: r.id,
					type: r.kind,
					title: r.title,
					date: r.started_at,
					passage: (r.parts[0]?.text ?? "").slice(0, 200),
					url: r.url,
				})),
		}),
	};
}

export function sampleClient(state: SampleState, rows = 0): Client {
	const table = handlers(state === "empty", rows);
	return {
		async call(name, input) {
			if (state === "loading") await new Promise(() => {});
			const handler = table[name];
			if (state === "error" || !handler) throw new Error(`${name} failed`);
			return handler(input as never) as never;
		},
		on: () => () => {},
	};
}
