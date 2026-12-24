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
	note_versions: [2, 1].map((version) => ({
		note_id: id("note", 1),
		owner_id,
		version,
		title: "Note 1",
		body: "Body",
		written_by: "owner",
		run_id: null,
		created_at: at(version),
	})),
	memories: [memory(1), memory(2, "proposed"), memory(3)],
	memory_versions: [memoryVersion(2), memoryVersion(1)],
	// The third memory's proof was for wording it no longer has.
	memory_evidence: [evidence(1, 1, 1), evidence(2, 1, 2), evidence(3, 3, 1)],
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

function app(maxRows?: number) {
	const fake = fakePostgrest(tables(), maxRows);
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
