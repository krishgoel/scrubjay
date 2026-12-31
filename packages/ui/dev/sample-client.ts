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
function timeline(data: typeof sample, rows: number) {
	const base = [...data.records].sort(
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

type Emit = (name: string, event: object) => void;

/** Changes the invented data before anything sees it; `bun run demo` moves its dates. */
type Prepare = <T>(value: T) => T;

function handlers(
	empty: boolean,
	rows: number,
	emit: Emit,
	prepare: Prepare,
): Handlers {
	const data = prepare(sample);
	const records = empty ? [] : timeline(data, rows);
	const archive = data.records.filter(
		(record) => record.source === "claude" && record.origin !== "routine",
	);
	const memories = empty ? [] : structuredClone(data.memories);
	const notes = empty ? [] : structuredClone(data.notes);
	const find = (id: string) => {
		const memory = memories.find((m) => m.id === id);
		if (!memory) throw new Error("No such memory");
		return memory;
	};
	/** Saves a new version, as the database would. */
	const change = (id: string, to: Partial<(typeof memories)[number]>) => {
		const memory = Object.assign(find(id), to);
		memory.version += 1;
		const { evidence: _, history, updated_at, ...fields } = memory;
		history.push({ ...fields, reason: null, run_id: null });
		emit("data.changed", {});
		return { memory: { ...fields, updated_at } };
	};
	let sources = empty ? [] : structuredClone(data.sources);
	let requests = empty
		? []
		: [
				{
					requestId: "req_1",
					clientName: "Example Assistant",
					redirectTo: "https://assistant.example/oauth/callback",
				},
			];
	let clients = empty
		? []
		: [
				{
					clientId: "client_1",
					name: "Notebook Helper",
					...prepare({
						firstCallAt: "2026-03-05T10:00:00Z",
						lastCallAt: "2026-03-06T09:20:00Z",
					}),
				},
			];
	let settings = { openAtLogin: true };
	let count = 0;
	/** An id no sample row has. */
	const invented = () => `f${(++count).toString(16).padStart(11, "0")}`;
	/** Applies a change and tells the screens, as the app would. */
	const saved = (change: () => void) => {
		change();
		emit("data.changed", {});
		return {};
	};
	const decide = (requestId: string) =>
		saved(() => {
			requests = requests.filter((r) => r.requestId !== requestId);
		});
	/** What `record.save` keeps beside a record. */
	const choices = new Map<
		string,
		{
			version: number;
			imported_title: string | null;
			project_by_owner: boolean;
			imported_project: (typeof records)[number]["project_id"];
		}
	>();
	const chosen = (id: string) => {
		const found = choices.get(id) ?? {
			version: 1,
			imported_title: null,
			project_by_owner: false,
			imported_project: null,
		};
		choices.set(id, found);
		return found;
	};
	const signedOut = { signedIn: false, email: null };
	return {
		"sources.sync": ({ kind }) =>
			saved(() => {
				sources = sources.map((s) =>
					s.kind === kind
						? {
								...s,
								lastError: null,
								...prepare({ lastSyncedAt: "2026-03-06T09:32:00Z" }),
							}
						: s,
				);
			}),
		"sources.pause": ({ kind, paused }) =>
			saved(() => {
				sources = sources.map((s) => (s.kind === kind ? { ...s, paused } : s));
			}),
		"sources.chooseImport": () => ({
			preview: {
				id: "preview_1",
				kind: "claude",
				zips: 1,
				chats: archive.length,
				...prepare({
					from: "2025-11-02T10:00:00Z",
					to: "2026-03-05T16:00:00Z",
				}),
				leftOut: [
					{ reason: "attached files, which aren't imported", count: 4 },
				],
				failed: [{ reason: "whole files that couldn't be read", count: 1 }],
			},
		}),
		"sources.cancelImport": () => ({}),
		"sources.importFile": () => {
			const newRecords = archive.filter(
				(item) => !records.some((record) => record.id === item.id),
			);
			records.push(...newRecords);
			if (
				newRecords.length &&
				!sources.some((source) => source.kind === "claude")
			)
				sources.push({
					kind: "claude",
					paused: true,
					lastError: null,
					lastSyncedAt: null,
				});
			emit("data.changed", {});
			return {
				report: {
					read: archive.length,
					added: newRecords.length,
					updated: 0,
					unchanged: archive.length - newRecords.length,
					failed: 0,
					notes: 0,
					unknown: {},
				},
			};
		},
		"connect.info": () => ({ serverUrl: "https://project.example/mcp" }),
		"connect.list": () => ({ requests, clients }),
		"connect.approve": ({ requestId }) => decide(requestId),
		"connect.deny": ({ requestId }) => decide(requestId),
		"connect.revoke": ({ clientId }) =>
			saved(() => {
				clients = clients.filter((c) => c.clientId !== clientId);
			}),
		"settings.get": () => settings,
		"settings.save": (next) => {
			settings = next as typeof settings;
			return settings;
		},
		"auth.state": () => ({ signedIn: true, email: "you@example.com" }),
		// Never finishes, so the waiting state can be seen.
		"auth.signIn": () => new Promise<typeof signedOut>(() => {}) as never,
		"auth.cancel": () => ({}),
		"auth.signOut": () => ({}),
		"timeline.list": ({ cursor, kind, project, source }) => {
			const matching = records.filter(
				(r) =>
					(!kind || r.kind === kind) &&
					(!project || r.project_id === project) &&
					(!source || r.source === source),
			);
			const from = Number(cursor ?? 0);
			return {
				records: matching
					.slice(from, from + PAGE)
					.map(({ parts: _, ...record }) => record),
				nextCursor: from + PAGE < matching.length ? String(from + PAGE) : null,
			};
		},
		"record.get": ({ id }) => {
			const found = records.find((r) => r.id === id);
			if (!found) throw new Error("No such record");
			return {
				record: {
					...found,
					version: chosen(id).version,
					imported_title: chosen(id).imported_title,
					project_by_owner: chosen(id).project_by_owner,
				},
				notes: notes
					.filter((note) => note.record_id === id)
					.map(({ history, ...note }) => ({
						...note,
						created_by: history[0]?.written_by ?? note.written_by,
					})),
				memories: memories
					.filter((m) => m.evidence.some((e) => e.record_id === id))
					.map(({ evidence: _, history: __, ...memory }) => memory),
			};
		},
		"record.save": ({ id, version, title, project }) => {
			const found = records.find((r) => r.id === id);
			if (!found) throw new Error("No such record");
			const mine = chosen(id);
			if (version !== mine.version)
				throw new Error("It changed since you opened it.");
			saved(() => {
				const theirs = mine.imported_title ?? found.title;
				found.title = title || theirs;
				mine.imported_title = found.title === theirs ? null : theirs;
				const source = mine.project_by_owner
					? mine.imported_project
					: found.project_id;
				// The source's own project, sent back, is still the source's.
				mine.project_by_owner =
					project === "" || (project !== undefined && project !== source);
				mine.imported_project = source;
				found.project_id = mine.project_by_owner ? project || null : source;
				mine.version += 1;
			});
			return { id, version: mine.version };
		},
		"server.state": () => ({ from: "build", host: null }),
		"server.save": () => ({}),
		"server.forget": () => ({}),
		"notes.get": ({ id }) => {
			const note = notes.find((note) => note.id === id);
			if (!note) throw new Error("No such note");
			return { note };
		},
		"memories.get": ({ id }) => ({ memory: structuredClone(find(id)) }),
		"memories.save": ({ id, version, kind, statement, ...rest }) => {
			const fields = {
				kind,
				statement,
				about: rest.about ?? null,
				project_id: rest.project ?? null,
				applies_when: rest.appliesWhen ?? null,
			};
			if (id) {
				if (find(id).version !== version)
					throw new Error("It changed since you opened it.");
				return change(id, fields);
			}
			const times = prepare({
				created_at: "2026-03-06T09:00:00Z",
				updated_at: "2026-03-06T09:00:00Z",
			});
			const made = {
				...fields,
				id: `mem_${invented()}` as (typeof memories)[number]["id"],
				status: "active" as const,
				basis: "entered" as const,
				valid_from: null,
				written_by: "owner",
				version: 1,
				...times,
				evidence: [],
				history: [],
			};
			memories.unshift(made);
			emit("data.changed", {});
			const { evidence: _, history: __, ...memory } = made;
			return { memory };
		},
		"memories.forget": ({ id }) =>
			saved(() => {
				memories.splice(memories.indexOf(find(id)), 1);
			}),
		"notes.save": ({ id, version, title, body, record_id }) => {
			if (!id) {
				const made = {
					id: `note_${invented()}` as (typeof notes)[number]["id"],
					kind: "note" as const,
					title,
					body,
					day: null,
					record_id: record_id ?? null,
					project_id: null,
					version: 1,
					written_by: "owner",
					...prepare({
						created_at: "2026-03-06T09:00:00Z",
						updated_at: "2026-03-06T09:00:00Z",
					}),
					history: [],
				};
				notes.unshift(made);
				emit("data.changed", {});
				const { history: _, ...fields } = made;
				return { note: fields };
			}
			const note = notes.find((note) => note.id === id);
			if (!note || note.version !== version)
				throw new Error("It changed since you opened it.");
			Object.assign(note, { title, body, written_by: "owner" });
			note.version += 1;
			note.history.push({
				version: note.version,
				title,
				body,
				written_by: "owner",
				run_id: null,
				created_at: note.updated_at,
			});
			emit("data.changed", {});
			const { history: _, ...fields } = note;
			return { note: fields };
		},
		"memories.approve": ({ id }) => change(id, { status: "active" }),
		"memories.withdraw": ({ id }) => change(id, { status: "withdrawn" }),
		"memories.restore": ({ id, toVersion }) => {
			const old = find(id).history.find((v) => v.version === toVersion);
			if (!old) throw new Error("No such version");
			return change(id, { statement: old.statement, status: old.status });
		},
		"projects.list": () => ({
			projects: empty
				? data.projects.filter((project) =>
						records.some((record) => record.project_id === project.id),
					)
				: data.projects,
		}),
		"notes.list": ({ kind }) => ({
			notes: notes
				// As the app does: with no kind, only the notes that stand alone.
				.filter((note) =>
					kind
						? note.kind === kind
						: note.kind !== "summary" && !note.record_id,
				)
				.map(({ history: _, ...note }) => note),
			nextCursor: null,
		}),
		"memories.list": ({ status }) => ({
			memories: memories
				.filter((memory) => !status || memory.status === status)
				.map(({ evidence: _, history: __, ...memory }) => memory),
			nextCursor: null,
		}),
		"activity.list": ({ cursor, project, source: from }) => {
			const at = (time: string) => prepare({ at: time }).at;
			const inProject = (id: string | null | undefined) =>
				!project || id === project;
			const changed = [
				{ i: 0, what: "suggested", by: "client_1", when: "05T17:20" },
				{ i: 1, what: "added", by: "owner", when: "05T12:00" },
				// From an AI that has since been disconnected.
				{ i: 2, what: "edited", by: "client_9", when: "03T18:00" },
			] as const;
			const written = [
				{ note: notes.find((n) => n.record_id), by: "routine" },
				{ note: notes.find((n) => !n.record_id && !n.day), by: "owner" },
			];
			const entries = [
				...records
					.filter(
						(record) =>
							record.origin !== "routine" && inProject(record.project_id),
					)
					.map(({ id, kind, title, source, started_at, ended_at }) => ({
						type: "record" as const,
						at: started_at,
						...{ id, kind, title, source, started_at, ended_at },
					})),
				...(empty ? [] : changed).flatMap(({ i, what, by, when }) => {
					const memory = memories.find(({ id }) => id === data.memories[i]?.id);
					if (!memory || !inProject(memory.project_id)) return [];
					const { id, statement } = memory;
					const time = at(`2026-03-${when}:00Z`);
					return [
						{ type: "memory" as const, at: time, id, statement, what, by },
					];
				}),
				...memories
					.filter(
						(memory) =>
							!data.memories.some(({ id }) => id === memory.id) &&
							inProject(memory.project_id),
					)
					.map((m) => ({
						type: "memory" as const,
						id: m.id,
						statement: m.statement,
						at: m.updated_at,
						what: "added" as const,
						by: "owner",
					})),
				...written.flatMap(({ note, by }) => {
					if (!note) return [];
					const record = records.find((record) => record.id === note.record_id);
					if (!inProject(note.project_id ?? record?.project_id)) return [];
					const { id, title, record_id, updated_at } = note;
					const what = "added" as const;
					return [
						{
							type: "note" as const,
							at: updated_at,
							...{ id, title, record_id, what, by },
						},
					];
				}),
			];
			entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
			const shown = from
				? entries.filter((e) => "source" in e && e.source === from)
				: entries;
			const start = Number(cursor ?? 0);
			return {
				entries: shown.slice(start, start + PAGE),
				nextCursor: start + PAGE < shown.length ? String(start + PAGE) : null,
			};
		},
		"sources.list": () => ({ sources }),
		"sources.summary": ({ today }) => ({
			sources: sources.flatMap(({ kind }) => {
				const times = records
					.filter((r) => r.source === kind && r.origin !== "routine")
					.map((r) => r.started_at)
					.sort();
				const newest = times.at(-1);
				if (!newest) return [];
				const newToday = times.filter(
					(t) => Date.parse(t) >= Date.parse(today),
				).length;
				return { kind, lastArrivedAt: newest, newestAt: newest, newToday };
			}),
		}),
		"search.query": ({ query, limit }) => ({
			results: [
				...memories.map((m) => ({
					id: m.id,
					type: "memory" as const,
					title: m.statement,
					date: m.updated_at,
					passage: "",
					url: null,
				})),
				...notes.map((note) => ({
					id: note.id,
					type: "note" as const,
					title: note.title,
					date: note.updated_at,
					passage: note.body.slice(0, 200),
					url: null,
				})),
				...records.map((r) => ({
					id: r.id,
					type: r.kind,
					title: r.title,
					date: r.started_at,
					passage: (r.parts[0]?.text ?? "").slice(0, 200),
					url: r.url,
				})),
			]
				.filter((r) =>
					`${r.title} ${r.passage}`.toLowerCase().includes(query.toLowerCase()),
				)
				.slice(0, limit),
		}),
	};
}

const ANSWER =
	"Deliveries move to **Monday** from next week, and the flour order goes out by Thursday noon.";

export function sampleClient(
	state: SampleState,
	rows = 0,
	prepare: Prepare = (value) => value,
): Client {
	const listeners = new Map<string, Set<(event: never) => void>>();
	const emit = (name: string, event: object) => {
		for (const listener of listeners.get(name) ?? []) listener(event as never);
	};
	const table = handlers(state === "empty", rows, emit, prepare);
	/** A pretend answer, a word at a time. */
	const answers = new Map<string, ReturnType<typeof setTimeout>[]>();
	table["ask.start"] = () => {
		const askId = `ask_${answers.size + 1}`;
		const words = ANSWER.split(/(?<= )/);
		const later = (step: number, run: () => void) => setTimeout(run, 60 * step);
		answers.set(askId, [
			...words.map((text, i) =>
				later(i + 1, () => emit("ask.delta", { askId, text })),
			),
			later(words.length + 1, () => emit("ask.done", { askId, error: null })),
		]);
		return { askId };
	};
	table["ask.cancel"] = (input) => {
		const { askId } = input as { askId: string };
		for (const timer of answers.get(askId) ?? []) clearTimeout(timer);
		return {};
	};
	return {
		async call(name, input) {
			if (state === "loading") await new Promise(() => {});
			const handler = table[name];
			if (state === "error" || !handler) throw new Error(`${name} failed`);
			return handler(input as never) as never;
		},
		on(name, listener) {
			const set = listeners.get(name) ?? new Set();
			listeners.set(name, set.add(listener));
			return () => set.delete(listener);
		},
	};
}
