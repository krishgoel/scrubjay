import { expect, spyOn, test } from "bun:test";
import { type DesktopCall, type DesktopOutput, recordId } from "@scrubjay/core";
import { SignedOut } from "../auth/signed-out.ts";
import { createBridge } from "../bridge.ts";
import { database } from "./database.ts";
import { fakePostgrest, type Tables } from "./fake.ts";
import { reads } from "./reads.ts";

const id = (prefix: string, n: number) =>
	`${prefix}_${n.toString(16).padStart(12, "0")}`;
const at = (hour: number) =>
	`2026-03-0${1 + Math.floor(hour / 24)}T${String(hour % 24).padStart(2, "0")}:00:00.123456+00:00`;
const owner_id = "00000000-0000-4000-8000-000000000001";

const record = (n: number, hour: number, kind = "meeting") => ({
	id: id("rec", n),
	owner_id,
	source_id: id("src", 1),
	external_id: `x${n}`,
	kind,
	origin: "main",
	title: `Invented ${n}`,
	project_id: n === 1 ? id("proj", 1) : null,
	url: null,
	participants: [],
	started_at: at(hour),
	ended_at: null,
	version: 3,
	imported_title: n === 1 ? "From the source" : null,
	project_by_owner: n === 1,
});
const part = (n: number, position: number, superseded: boolean) => ({
	id: n,
	owner_id,
	record_id: id("rec", 1),
	position,
	role: "speaker",
	speaker: n === 2 ? null : "Asha",
	said_at: null,
	text: `line ${n}`,
	superseded_at: superseded ? at(1) : null,
});
const note = (n: number, extra: object) => ({
	id: id("note", n),
	owner_id,
	kind: "note",
	title: `Note ${n}`,
	body: "Body",
	day: null,
	record_id: id("rec", 1),
	project_id: null,
	version: 2,
	written_by: "owner",
	created_at: at(1),
	updated_at: at(n),
	superseded_at: null,
	...extra,
});
const fields = (n: number, status = "active") => ({
	kind: "fact",
	statement: `Statement ${n}`,
	about: null,
	project_id: null,
	applies_when: null,
	basis: "stated",
	status,
	valid_from: null,
	version: 2,
	written_by: "owner",
});
const memory = (n: number, status?: string) => ({
	id: id("mem", n),
	owner_id,
	...fields(n, status),
	created_at: at(1),
	updated_at: at(n),
});
const memoryVersion = (version: number) => ({
	memory_id: id("mem", 1),
	owner_id,
	...fields(1),
	version,
	reason: null,
	run_id: null,
	created_at: at(version),
});
const evidence = (n: number, mem: number, version: number) => ({
	id: n,
	owner_id,
	memory_id: id("mem", mem),
	version,
	record_id: id("rec", 1),
	part_id: 1,
	quote: "exact words here",
	reported_by: null,
	reported_at: at(n),
});

const tables = (): Tables => ({
	sources: [{ id: id("src", 1), owner_id, kind: "pocket" }],
	// Two share a time, so paging must break the tie.
	records: Array.from({ length: 120 }, (_, i) =>
		record(i + 1, i < 2 ? 0 : i % 70, i % 3 ? "meeting" : "conversation"),
	),
	// Positions don't follow the ids.
	parts: [
		part(3, 0, false),
		part(1, 1, false),
		part(2, 2, false),
		part(4, 1, true),
	],
	notes: [
		note(1, {}),
		note(2, { superseded_at: at(2) }),
		note(3, { kind: "daily", day: "2026-03-01" }),
		note(4, {
			kind: "daily",
			day: "2026-03-02",
			record_id: null,
			updated_at: at(1),
		}),
	],
	note_versions: [2, 1]
		.map((version) => ({
			note_id: id("note", 1),
			owner_id,
			version,
			title: "Note 1",
			body: "Body",
			written_by: "owner",
			run_id: null,
			created_at: at(version),
		}))
		.concat({
			note_id: id("note", 3),
			owner_id,
			version: 1,
			title: "Note 3",
			body: "Body",
			written_by: "Claude",
			run_id: null,
			created_at: at(1),
		}),
	memories: [
		memory(1),
		memory(2, "proposed"),
		memory(3),
		memory(4, "replaced"),
	],
	memory_versions: [memoryVersion(2), memoryVersion(1)],
	// The third memory's proof was for wording it no longer has.
	memory_evidence: [
		evidence(1, 1, 1),
		evidence(2, 1, 2),
		evidence(3, 3, 1),
		evidence(4, 4, 2),
	],
	projects: [{ id: id("proj", 1), owner_id, name: "Invented", folders: [] }],
	runs: [
		{
			id: id("run", 1),
			owner_id,
			actor: "routine",
			status: "done",
			started_at: at(2),
			finished_at: at(3),
		},
	],
});

function app(maxRows?: number, data = tables()) {
	const fake = fakePostgrest(data, maxRows);
	const library = database(fake.send);
	const bridge = createBridge({
		handlers: reads(library),
		describe: {},
		confirm: async () => false,
	});
	/** As the window: through the bridge, so core checks every answer. */
	const ask = (name: DesktopCall, input: unknown) =>
		bridge({ url: "app://scrubjay/", isMainFrame: true }, name, input);
	const get = async <Name extends DesktopCall>(name: Name, input: unknown) => {
		const reply = await ask(name, input);
		if (!reply.ok) throw new Error(`${name}: ${reply.error}`);
		return reply.value as DesktopOutput<Name>;
	};
	return { ...fake, library, ask, get };
}

async function everyPage(get: ReturnType<typeof app>["get"], filter: object) {
	const seen: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await get("timeline.list", { ...filter, cursor });
		seen.push(...page.records.map((r) => r.id));
		cursor = page.nextCursor ?? undefined;
	} while (cursor);
	return seen;
}

test("the timeline pages newest first, losing and repeating nothing", async () => {
	const { get } = app();
	const all = await everyPage(get, {});
	const expected = tables()
		.records?.sort((a, b) =>
			`${b.started_at} ${b.id}`.localeCompare(`${a.started_at} ${a.id}`),
		)
		.map((r) => r.id);
	expect(all).toEqual(expected as string[]);
	expect(await everyPage(get, { kind: "conversation" })).toHaveLength(40);
	expect(await everyPage(get, { project: id("proj", 1) })).toEqual([
		id("rec", 1),
	]);
	const [first] = (await get("timeline.list", {})).records;
	expect(first?.source).toBe("pocket");
	expect(await everyPage(get, { source: "pocket" })).toEqual(all);
	expect(await everyPage(get, { source: "claude" })).toEqual([]);
});

test("the sources summary is asked for from the start of the owner's day", async () => {
	const { get, state, requests } = app();
	const at = "2026-03-10T07:00:00+00:00";
	state.rpc.sources_summary = {
		sources: [
			{ kind: "pocket", last_arrived_at: at, newest_at: at, new_today: 2 },
		],
	};
	const today = "2026-03-10T00:00:00+05:30";
	expect(await get("sources.summary", { today })).toEqual({
		sources: [{ kind: "pocket", lastArrivedAt: at, newestAt: at, newToday: 2 }],
	});
	expect(JSON.parse(requests.at(-1)?.body ?? "")).toEqual({
		input: { today },
	});
});

test("a server that gives fewer rows than asked doesn't end a list", async () => {
	const { get } = app(7);
	expect(new Set(await everyPage(get, {})).size).toBe(120);
});

test("a change between two requests loses and repeats nothing", async () => {
	const rows = ["b", "c", "a"].map((name, i) => ({
		id: id("proj", i + 1),
		name,
		folders: [],
	}));
	const fake = fakePostgrest({ projects: rows }, 1);
	const library = database(async (path, init) => {
		const response = await fake.send(path, init);
		// The first project is renamed to sort last, while the rest are still unread.
		if (rows[0]) rows[0].name = "z";
		return response;
	});
	const found = await reads(library)["projects.list"]?.({});
	expect(found?.projects.map((p) => `${p.name}`)).toEqual(["a", "b", "c"]);
});

test("notes beside a record are newest first, with or without fractions", async () => {
	const at = (seconds: string) => `2026-03-01T00:00:${seconds}+00:00`;
	const all = tables();
	all.notes = [
		note(1, { updated_at: at("00") }),
		note(2, { updated_at: at("00.1") }),
		note(3, { updated_at: at("00.099999") }),
		note(4, { updated_at: at("00.1") }),
	];
	const found = await reads(database(fakePostgrest(all).send))["record.get"]?.({
		id: recordId.parse(id("rec", 1)),
	});
	// Equal times go by id, as the lists do.
	expect(found?.notes.map((n) => `${n.id}`)).toEqual(
		[4, 2, 3, 1].map((n) => id("note", n)),
	);
});

test("a server that repeats itself can't keep a list going", async () => {
	const row = { id: id("proj", 1), name: "Invented", folders: [] };
	let requests = 0;
	const library = database(async () =>
		// Gives up eventually, so a missing guard fails rather than hangs.
		Response.json(requests++ < 5 ? [row] : []),
	);
	await expect(reads(library)["projects.list"]?.({})).rejects.toThrow(
		"didn't move",
	);
});

test("a record comes with its current parts, notes and memories only", async () => {
	// A server that gives two rows at a time.
	const { get } = app(2);
	const found = await get("record.get", { id: id("rec", 1) });
	expect(found.record.parts.map((p) => [p.part_id, p.speaker, p.text])).toEqual(
		[
			["part_3", "Asha", "line 3"],
			["part_1", "Asha", "line 1"],
			["part_2", "speaker", "line 2"],
		],
	);
	expect(found.notes.map((n) => `${n.id}`)).toEqual([
		id("note", 3),
		id("note", 1),
	]);
	expect(found.memories.map((m) => `${m.id}`)).toEqual([id("mem", 1)]);
	// Who wrote each note first: an AI's edit doesn't take it from the owner.
	expect(found.notes.map((n) => n.created_by)).toEqual(["Claude", "owner"]);
	// What a rename needs: the version, and whose title and project these are.
	expect(found.record).toMatchObject({
		version: 3,
		imported_title: "From the source",
		project_by_owner: true,
	});
});

test("a chat whose later half was imported first reads in time order", async () => {
	// Positions say c d a b; `u` has no time and keeps its place.
	const lines = [
		["c", at(3)],
		["d", at(4)],
		["u", null],
		["a", at(1)],
		["b", at(2)],
		["e", at(4)],
	] as const;
	for (const [kind, expected] of [
		["conversation", "abucde"],
		// A meeting's positions are the transcript's own.
		["meeting", "cduabe"],
	] as const) {
		const all = tables();
		all.records = [record(1, 0, kind)];
		all.parts = lines.map(([text, said_at], position) => ({
			...part(position + 1, position, false),
			text,
			said_at,
		}));
		const found = await reads(database(fakePostgrest(all).send))[
			"record.get"
		]?.({ id: recordId.parse(id("rec", 1)) });
		expect(found?.record.parts.map((p) => p.text).join("")).toBe(expected);
	}
});

test("the notes list holds only notes that stand alone", async () => {
	const data = tables();
	data.notes?.push(
		note(5, { record_id: null }),
		note(6, { record_id: null, kind: "summary" }),
	);
	const { get } = app(undefined, data);
	const { notes } = await get("notes.list", {});
	// Not the summary, nor notes 1 and 3, which belong to a meeting.
	expect(notes.map((n) => `${n.id}`)).toEqual([id("note", 5), id("note", 4)]);
});

test("notes hide replaced ones, and daily notes come by day", async () => {
	const { get, ask } = app();
	const daily = await get("notes.list", { kind: "daily" });
	expect(daily.notes.map((n) => n.day)).toEqual(["2026-03-02", "2026-03-01"]);
	const all = await get("notes.list", {});
	expect(all.notes.map((n) => `${n.id}`)).not.toContain(id("note", 2));
	const one = await get("notes.get", { id: id("note", 1) });
	expect(one.note.history.map((v) => v.version)).toEqual([1, 2]);
	expect((await ask("notes.get", { id: id("note", 2) })).ok).toBe(false);
});

test("memories, projects, runs and search", async () => {
	const { get, state, requests } = app();
	const proposed = await get("memories.list", { status: "proposed" });
	expect(proposed.memories.map((m) => `${m.id}`)).toEqual([id("mem", 2)]);
	const { memory } = await get("memories.get", { id: id("mem", 1) });
	expect(memory.history.map((v) => v.version)).toEqual([1, 2]);
	expect(memory.evidence.map((e) => `${e.part_id}`)).toEqual([
		"part_1",
		"part_1",
	]);
	expect((await get("projects.list", {})).projects).toHaveLength(1);
	expect((await get("runs.list", {})).runs[0]?.finishedAt).toBe(at(3));
	state.rpc.search = { results: [] };
	await get("search.query", { query: "plan" });
	const sent = requests.at(-1);
	expect(sent?.path).toBe("/rest/v1/rpc/search");
	expect(JSON.parse(sent?.body ?? "").input.query).toBe("plan");
});

test("a window can't write its own query through a cursor", async () => {
	const { ask, requests } = app();
	const forge = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	for (const cursor of [
		"nonsense",
		forge(["timeline", 'x",id.not.is.null,and(id.eq."', id("rec", 1)]),
		forge(["timeline", at(1), "rec_1),owner_id.not.is.null"]),
		forge(["runs", at(1), id("rec", 1)]),
	])
		expect((await ask("timeline.list", { cursor })).ok).toBe(false);
	expect(requests).toEqual([]);
});

test("the window gets one plain message, never the database's own", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const { ask, state } = app();
	const said = async () => {
		const reply = await ask("projects.list", {});
		return reply.ok ? "ok" : reply.error;
	};
	state.refusal = {
		status: 400,
		body: { code: "PT400", message: "Fixed words." },
	};
	expect(await said()).toBe("Fixed words.");
	state.refusal = {
		status: 500,
		body: { code: "42703", message: "column secret_value" },
	};
	expect(await said()).toBe("Something went wrong.");
	state.refusal = { status: 401, body: {} };
	expect(await said()).toBe("You're signed out. Sign in again.");
	expect(JSON.stringify(log.mock.calls)).not.toContain("secret_value");
	log.mockRestore();

	const offline = (error: Error) =>
		createBridge({
			handlers: reads(database(async () => Promise.reject(error))),
			describe: {},
			confirm: async () => false,
		})({ url: "app://scrubjay/", isMainFrame: true }, "projects.list", {});
	expect(await offline(new TypeError("fetch failed"))).toEqual({
		ok: false,
		error: "Couldn't reach your library.",
	});
	expect(await offline(new SignedOut())).toEqual({
		ok: false,
		error: "You're signed out. Sign in again.",
	});
	const { ask: missing } = app();
	expect(await missing("record.get", { id: id("rec", 999) })).toEqual({
		ok: false,
		error: "That isn't in your library.",
	});
});

test("a row that isn't as expected is left out, not the whole list", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const all = tables();
	const far = "30000-01-01T00:00:00+00:00";
	// A full page of rows that can't be shown, then ten that can.
	all.records = Array.from({ length: 60 }, (_, i) =>
		i > 0 && i < 51
			? { ...record(i + 1, 0), started_at: far }
			: record(i + 1, i),
	);
	all.projects?.push({
		id: id("proj", 2),
		owner_id,
		name: "secret_value",
		folders: Array.from({ length: 51 }, () => "f"),
	});
	all.memories?.push({ ...memory(5), statement: "" });
	all.runs?.push({ ...all.runs[0], id: id("run", 2), started_at: far });
	// Beside the meeting and in the histories too.
	all.notes?.push(note(5, { title: "", record_id: null }));
	all.memories?.push({ ...memory(6), statement: "x".repeat(301) });
	all.memory_evidence?.push(evidence(5, 6, 2), {
		...evidence(6, 1, 2),
		reported_at: far,
	});
	all.memory_versions?.push({ ...memoryVersion(3), created_at: far });
	all.note_versions?.push({ ...all.note_versions[0], version: 3, title: "" });
	all.parts?.push({ ...part(5, 3, false), said_at: far } as never);
	const fake = fakePostgrest(all);
	fake.state.rpc.search = {
		results: [
			{
				id: id("rec", 1),
				type: "meeting",
				title: "secret_value",
				date: at(1),
				passage: "",
				url: "javascript:alert(1)",
			},
		],
	};
	const bridge = createBridge({
		handlers: reads(database(fake.send)),
		describe: {},
		confirm: async () => false,
	});
	const get = async (name: DesktopCall, input: unknown) => {
		const reply = await bridge(
			{ url: "app://scrubjay/", isMainFrame: true },
			name,
			input,
		);
		if (!reply.ok) throw new Error(`${name}: ${reply.error}`);
		return reply.value as Record<string, unknown[]> & { nextCursor: string };
	};
	// A screen takes an empty page for the end, so the bad one is read past.
	const first = await get("timeline.list", {});
	expect(first.records).toHaveLength(10);
	expect(first.nextCursor).toBeNull();
	expect((await get("projects.list", {})).projects).toHaveLength(1);
	expect((await get("memories.list", {})).memories).toHaveLength(4);
	expect((await get("notes.list", {})).notes).toHaveLength(1);
	const beside = (await get("record.get", { id: id("rec", 1) })) as unknown as {
		record: { parts: unknown[] };
		notes: unknown[];
		memories: unknown[];
	};
	expect([
		beside.record.parts.length,
		beside.notes.length,
		beside.memories.length,
	]).toEqual([3, 2, 1]);
	const one = (await get("memories.get", { id: id("mem", 1) })) as unknown as {
		memory: { evidence: unknown[]; history: unknown[] };
	};
	expect([one.memory.evidence.length, one.memory.history.length]).toEqual([
		2, 2,
	]);
	const written = (await get("notes.get", {
		id: id("note", 1),
	})) as unknown as {
		note: { history: unknown[] };
	};
	expect(written.note.history).toHaveLength(2);
	expect((await get("runs.list", {})).runs).toHaveLength(1);
	expect((await get("search.query", { query: "plan" })).results).toEqual([]);
	const said = JSON.stringify(log.mock.calls);
	expect(said).toContain("project: 1 left out");
	expect(said).not.toContain("secret_value");
	log.mockRestore();
});

test("a page can end on a row that can't be shown", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const all = tables();
	// As text the odd year sorts after 2026 and before 1100, so it ends page one.
	const times = (i: number) =>
		i < 49 ? at(i) : i === 49 ? "12000-01-01T00:00:00+00:00" : undefined;
	all.records = Array.from({ length: 60 }, (_, i) => ({
		...record(i + 1, 0),
		started_at: times(i) ?? "1100-01-01T00:00:00+00:00",
	}));
	const bridge = createBridge({
		handlers: reads(database(fakePostgrest(all).send)),
		describe: {},
		confirm: async () => false,
	});
	const page = async (cursor?: string) => {
		const reply = await bridge(
			{ url: "app://scrubjay/", isMainFrame: true },
			"timeline.list",
			{ cursor },
		);
		if (!reply.ok) throw new Error(reply.error);
		return reply.value as { records: unknown[]; nextCursor: string };
	};
	const first = await page();
	expect(first.records).toHaveLength(49);
	expect((await page(first.nextCursor)).records).toHaveLength(10);
	log.mockRestore();
});

test("unusable rows from a server that repeats itself don't loop", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const rows = Array.from({ length: 51 }, (_, i) => ({
		id: id("run", i + 1),
		started_at: at(1),
		status: "odd",
	}));
	let requests = 0;
	const library = database(async () =>
		Response.json(requests++ < 5 ? rows : []),
	);
	await expect(reads(library)["runs.list"]?.({})).rejects.toThrow(
		"didn't move",
	);
	log.mockRestore();
});

test("a page of any size can be read", async () => {
	const rows = Array.from({ length: 1_000_000 }, (_, i) => ({
		id: id("proj", i + 1),
		name: "n",
		folders: [],
	}));
	let pages = 0;
	const library = database(async () => Response.json(pages++ ? [] : rows));
	const found = await reads(library)["projects.list"]?.({});
	expect(found?.projects).toHaveLength(rows.length);
}, 60_000);

test("one list's cursor is no use to another", async () => {
	const { get, ask } = app();
	const { nextCursor } = await get("timeline.list", {});
	for (const name of ["runs.list", "notes.list", "memories.list"] as const)
		expect((await ask(name, { cursor: nextCursor })).ok).toBe(false);
});

test("a history that can't be read isn't shown as an empty one", async () => {
	const fake = fakePostgrest(tables());
	for (const [name, part, item] of [
		["memories.get", "memory_versions", id("mem", 1)],
		["notes.get", "note_versions", id("note", 1)],
	] as const) {
		const bridge = createBridge({
			handlers: reads(
				database(async (path, init) =>
					path.includes(part)
						? Response.json({}, { status: 503 })
						: fake.send(path, init),
				),
			),
			describe: {},
			confirm: async () => false,
		});
		expect(
			await bridge({ url: "app://scrubjay/", isMainFrame: true }, name, {
				id: item,
			}),
		).toEqual({ ok: false, error: "Couldn't reach your library." });
	}
});

test("activity passes the database's page on, without rows core can't show", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const { get, state } = app();
	const entry = {
		type: "memory",
		at: at(1),
		id: id("mem", 1),
		statement: "The gate is blue",
		what: "added",
		by: "owner",
	};
	state.rpc.activity = {
		entries: [entry, { ...entry, what: "shredded" }],
		next_cursor: "later",
	};
	expect(await get("activity.list", {})).toEqual({
		entries: [entry],
		nextCursor: "later",
	} as never);
	log.mockRestore();
});
