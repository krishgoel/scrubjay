// The client over core's invented data, for the dev page only.
import type { DesktopCall, DesktopInput, DesktopOutput } from "@scrubjay/core";
import { sample } from "@scrubjay/core/sample";
import type { Client } from "../src/client.ts";

export type SampleState = "ready" | "empty" | "loading" | "error";

type Handlers = {
	[Name in DesktopCall]?: (input: DesktopInput<Name>) => DesktopOutput<Name>;
};

const newestFirst = [...sample.records].sort(
	(a, b) => Date.parse(b.started_at) - Date.parse(a.started_at),
);

function handlers(empty: boolean): Handlers {
	const records = empty ? [] : newestFirst;
	const memories = empty ? [] : sample.memories;
	const notes = empty ? [] : sample.notes;
	return {
		"timeline.list": () => ({
			records: records.map(({ parts: _, ...record }) => record),
			nextCursor: null,
		}),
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
		"search.query": ({ query }) => ({
			results: records
				.filter((r) => r.title.toLowerCase().includes(query.toLowerCase()))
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

export function sampleClient(state: SampleState): Client {
	const table = handlers(state === "empty");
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
