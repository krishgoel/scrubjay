import { expect, spyOn, test } from "bun:test";
import type { DesktopCall, DesktopOutput } from "@scrubjay/core";
import { createBridge } from "../bridge.ts";
import { database, type Row, type Send } from "./database.ts";
import { fakePostgrest, type Tables } from "./fake.ts";
import { writes } from "./writes.ts";

const id = (prefix: string, n: number) =>
	`${prefix}_${n.toString(16).padStart(12, "0")}`;
const at = "2026-03-01T00:00:00+00:00";
const CHANGED = "It changed since you opened it.";

const memory = {
	id: id("mem", 1),
	kind: "fact",
	statement: "Invented",
	about: null,
	project_id: null,
	applies_when: null,
	basis: "entered",
	status: "active",
	valid_from: null,
	version: 1,
	written_by: "owner",
	created_at: at,
	updated_at: at,
};

/** Lane A's functions, as agreed with them, over the fake tables. */
function app() {
	const tables: Tables & { memories: Row[]; notes: Row[] } = {
		memories: [{ ...memory }],
		memory_versions: [{ ...memory, memory_id: memory.id }],
		notes: [],
		records: [{ id: id("rec", 1), version: 1 }],
	};
	const fake = fakePostgrest(tables);
	const answers = new Map<unknown, unknown>();
	const saved: Row[] = [];
	const refuse = (code: string, message: string) =>
		Response.json({ code, message }, { status: Number(code.slice(2)) });

	function save(rows: Row[], prefix: string, input: Row, fresh: object) {
		const { request_id, id: old, version, project, ...fields } = input;
		if (answers.has(request_id)) return Response.json(answers.get(request_id));
		let row = rows.find((other) => other.id === old);
		if (old && version && row?.version !== version)
			return refuse("PT409", "Stale.");
		if (!old && input.day && rows.some((other) => other.day === input.day))
			return refuse("PT422", "That day already has a daily note.");
		if (!row) {
			row = { ...fresh, id: id(prefix, rows.length + 2), version: 0 };
			rows.push(row);
		}
		Object.assign(row, fields, { version: (row.version as number) + 1 });
		const answer = { id: row.id, version: row.version };
		answers.set(request_id, answer);
		return Response.json(answer);
	}

	const functions: Record<string, (input: Row) => Response> = {
		save_memory: (input) => save(tables.memories, "mem", input, memory),
		save_note: (input) =>
			save(tables.notes, "note", input, {
				day: null,
				record_id: null,
				project_id: null,
				written_by: "owner",
				created_at: at,
				updated_at: at,
			}),
		// A project has no version, so its only refusal of this kind is a clash.
		save_project: (input) =>
			!answers.has(input.request_id) &&
			saved.some((other) => other.name === input.name && other.id !== input.id)
				? refuse("PT409", "That name is taken.")
				: save(saved, "proj", input, {}),
		save_record: (input) => {
			const row = tables.records?.[0] as Row;
			if (answers.has(input.request_id))
				return Response.json(answers.get(input.request_id));
			if (row.version !== input.version) return refuse("PT409", "Stale.");
			row.version = (row.version as number) + 1;
			const answer = { id: row.id, version: row.version };
			answers.set(input.request_id, answer);
			return Response.json(answer);
		},
		revise_memory: (input) => {
			const row = tables.memories.find((other) => other.id === input.id) as Row;
			if (row.version !== input.version)
				return Response.json({ result: "conflict", current: { ...row } });
			const old = tables.memory_versions?.find(
				(other) => other.version === input.to_version,
			);
			Object.assign(
				row,
				input.action === "withdraw"
					? { status: "withdrawn" }
					: { statement: old?.statement, status: old?.status },
				{ version: (row.version as number) + 1 },
			);
			return Response.json({ result: "revised", id: row.id });
		},
	};

	/** The next answer to a matching request is lost after the server acted. */
	let losing: string | undefined;
	let garbling: string | undefined;
	const sent: Row[] = [];
	const send: Send = async (path, init) => {
		const name = path.match(/rpc\/(\w+)/)?.[1];
		let response: Response;
		if (name) {
			const { input } = JSON.parse(init?.body as string);
			sent.push(input);
			response = functions[name]?.(input) as Response;
		} else response = await fake.send(path, init);
		if (losing && path.includes(losing)) {
			losing = undefined;
			throw new TypeError("connection lost");
		}
		if (garbling && path.includes(garbling)) {
			garbling = undefined;
			return Response.json([{ id: "not what core expects" }]);
		}
		return response;
	};

	let changes = 0;
	const bridge = createBridge({
		handlers: writes(database(send), () => changes++),
		describe: {},
		confirm: async () => false,
	});
	const ask = (
		name: DesktopCall,
		input: unknown,
		clicked: boolean | "space" = true,
	) =>
		bridge(
			{
				url: "app://scrubjay/",
				isMainFrame: true,
				// Space counts only where the bridge says so.
				spendInput: (space) => (clicked === "space" ? space : clicked),
			},
			name,
			input,
		);
	const get = async <Name extends DesktopCall>(name: Name, input: unknown) => {
		const reply = await ask(name, input);
		if (!reply.ok) throw new Error(`${name}: ${reply.error}`);
		return reply.value as DesktopOutput<Name>;
	};
	return {
		ask,
		get,
		tables,
		saved,
		sent,
		lose: (part: string) => {
			losing = part;
		},
		garble: (part: string) => {
			garbling = part;
		},
		changes: () => changes,
	};
}

const fresh = { kind: "preference", statement: "Invented preference" };
const note = { kind: "note", title: "Invented", body: "Body" };
const edit = { id: id("mem", 1), version: 1, kind: "fact", statement: "New" };

test("a save carries the version the owner saw and returns what was stored", async () => {
	const { get, sent, changes } = app();
	const { memory } = await get("memories.save", {
		...edit,
		appliesWhen: "writing",
		validFrom: "2026-03-01",
	});
	expect([memory.statement, memory.version]).toEqual(["New", 2]);
	expect(sent[0]).toMatchObject({
		version: 1,
		applies_when: "writing",
		valid_from: "2026-03-01",
	});
	const made = await get("notes.save", note);
	expect(made.note.title).toBe("Invented");
	const { project } = await get("projects.save", {
		name: "Invented",
		folders: [],
	});
	expect(project.name).toBe("Invented");
	expect(changes()).toBe(3);
});

test("saving again after a lost answer makes nothing twice", async () => {
	for (const lost of ["rpc/", "rest/v1/memories"]) {
		const { ask, tables, lose, changes } = app();
		lose(lost);
		expect((await ask("memories.save", fresh)).ok).toBe(false);
		// Nothing was confirmed if the answer to the write itself was lost.
		expect(changes()).toBe(lost === "rpc/" ? 0 : 1);
		expect((await ask("memories.save", fresh)).ok).toBe(true);
		expect(tables.memories).toHaveLength(2);
		// Once answered, the same words again are a new memory.
		await ask("memories.save", fresh);
		expect(tables.memories).toHaveLength(3);
	}
	const { ask, tables, saved, lose } = app();
	for (const [name, input] of [
		["notes.save", note],
		["projects.save", { name: "Invented", folders: [] }],
		["memories.save", edit],
	] as const) {
		lose("rpc/");
		await ask(name, input);
		expect((await ask(name, input)).ok).toBe(true);
	}
	expect(tables.notes).toHaveLength(1);
	expect(saved).toHaveLength(1);
	expect(tables.memories[0]?.version).toBe(2);
});

test("a saved row that doesn't pass the check is still the same save", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const { ask, tables, garble } = app();
	garble("rest/v1/memories");
	expect((await ask("memories.save", fresh)).ok).toBe(false);
	expect((await ask("memories.save", fresh)).ok).toBe(true);
	expect(tables.memories).toHaveLength(2);
	log.mockRestore();
});

test("a clash that isn't staleness keeps its own words", async () => {
	const { ask } = app();
	await ask("projects.save", { name: "Invented", folders: [] });
	const second = { id: id("proj", 9), name: "Invented", folders: [] };
	expect(await ask("projects.save", second)).toEqual({
		ok: false,
		error: "That name is taken.",
	});
});

test("something forgotten after a lost answer can be written again", async () => {
	const { ask, tables, lose } = app();
	lose("rpc/");
	await ask("memories.save", fresh);
	tables.memories.pop();
	// The database answers the retry with the id of what was forgotten.
	expect((await ask("memories.save", fresh)).ok).toBe(false);
	expect((await ask("memories.save", fresh)).ok).toBe(true);
	expect(tables.memories).toHaveLength(2);
});

test("only so many unanswered saves are remembered", async () => {
	const { ask, sent, lose } = app();
	const failed = async (n: number) => {
		lose("rpc/");
		await ask("memories.save", { ...fresh, statement: `Invented ${n}` });
		return sent.at(-1)?.request_id;
	};
	const ids = [];
	for (let n = 0; n <= 100; n++) ids.push(await failed(n));
	// The latest is still recognised; the oldest has made room.
	expect(await failed(100)).toBe(ids[100] as string);
	expect(await failed(1)).toBe(ids[1] as string);
	expect(await failed(0)).not.toBe(ids[0] as string);
});

test("a stale save says so, and nothing is announced", async () => {
	const { ask, tables, changes } = app();
	const stale = await ask("memories.save", { ...edit, version: 7 });
	expect(stale).toEqual({ ok: false, error: CHANGED });
	expect(changes()).toBe(0);
	// A new daily note for a taken day isn't something that changed.
	const daily = { ...note, kind: "daily", day: "2026-03-01" };
	await ask("notes.save", daily);
	expect(await ask("notes.save", { ...daily, title: "Other" })).toEqual({
		ok: false,
		error: "That day already has a daily note.",
	});
	expect(tables.notes).toHaveLength(1);
});

test("withdraw and restore happen once, however often they're sent", async () => {
	const ref = { id: id("mem", 1), version: 1 };
	const { get, ask, tables, lose, changes } = app();
	lose("rpc/");
	await ask("memories.withdraw", ref);
	expect((await get("memories.withdraw", ref)).memory.status).toBe("withdrawn");
	const back = { id: ref.id, version: 2, toVersion: 1 };
	lose("rpc/");
	await ask("memories.restore", back);
	expect((await get("memories.restore", back)).memory.status).toBe("active");
	expect(tables.memories[0]?.version).toBe(3);
	expect(changes()).toBe(2);
});

test("a change made elsewhere isn't taken for our own", async () => {
	const { ask, tables, changes } = app();
	// Edited, not withdrawn, since the owner looked.
	Object.assign(tables.memories[0] as Row, { version: 2, statement: "Theirs" });
	for (const [name, input] of [
		["memories.withdraw", { id: id("mem", 1), version: 1 }],
		["memories.restore", { id: id("mem", 1), version: 1, toVersion: 1 }],
	] as const)
		expect(await ask(name, input)).toEqual({ ok: false, error: CHANGED });
	// Withdrawn, but two changes on: not the withdrawal that was asked for.
	Object.assign(tables.memories[0] as Row, {
		version: 3,
		status: "withdrawn",
	});
	const ref = { id: id("mem", 1), version: 1 };
	expect((await ask("memories.withdraw", ref)).ok).toBe(false);
	expect(changes()).toBe(0);
});

test("a project saved again after a newer save is a save of its own", async () => {
	const { ask, get, saved, lose } = app();
	const { project } = await get("projects.save", { name: "One", folders: [] });
	const alpha = { id: project.id, name: "Alpha", folders: [] };
	lose("rpc/");
	expect((await ask("projects.save", alpha)).ok).toBe(false);
	await get("projects.save", { ...alpha, name: "Beta" });
	await get("projects.save", alpha);
	expect(saved[0]?.name).toBe("Alpha");
});

test("a null character, which Postgres would log with the text, is not sent", async () => {
	const { get, sent } = app();
	await get("projects.save", { name: "a\0b", folders: ["/c\0d"] });
	expect(sent[0]).toMatchObject({ name: "ab", folders: ["/cd"] });
});

// Saving or restoring an instruction puts it in force, and withdrawing a
// proposed one is how a script would get to rewrite it.
test("a memory is saved, withdrawn or restored only after a real press", async () => {
	const { ask, sent } = app();
	const ref = { id: id("mem", 1), version: 1 };
	for (const [name, input] of [
		["memories.save", fresh],
		["memories.withdraw", ref],
		["memories.restore", { ...ref, toVersion: 1 }],
	] as const)
		expect(await ask(name, input, false)).toEqual({
			ok: false,
			error: "Not allowed.",
		});
	expect(sent).toEqual([]);
});

const rename = { id: id("rec", 1), version: 1, title: "Invented title" };

test("a record's title and project are saved as typed", async () => {
	const { get, sent, changes } = app();
	// "" is the owner saying no project; left out, the source decides.
	expect<unknown>(await get("record.save", { ...rename, project: "" })).toEqual(
		{
			id: id("rec", 1),
			version: 2,
		},
	);
	expect(sent[0]).toMatchObject({ ...rename, project: "" });
	expect(sent[0]?.request_id).toBeString();
	expect(changes()).toBe(1);
});

test("a record save that is stale, unclicked or repeated does no harm", async () => {
	const { ask, tables, sent, lose, changes } = app();
	expect(await ask("record.save", rename, false)).toEqual({
		ok: false,
		error: "Not allowed.",
	});
	lose("rpc/");
	await ask("record.save", rename);
	expect((await ask("record.save", rename)).ok).toBe(true);
	expect(sent[0]?.request_id).toBe(sent[1]?.request_id as string);
	expect(tables.records?.[0]?.version).toBe(2);
	expect(await ask("record.save", { ...rename, title: "Older" })).toEqual({
		ok: false,
		error: CHANGED,
	});
	expect(changes()).toBe(1);
});

// Sent as "", the database would take it for the owner saying none.
test("a project the page left out stays left out", async () => {
	const { get, sent } = app();
	await get("record.save", rename);
	expect(sent[0]).not.toHaveProperty("project");
});

test("Space on Save counts as the press", async () => {
	const { ask } = app();
	expect((await ask("record.save", rename, "space")).ok).toBe(true);
});
