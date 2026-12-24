import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importedRecord, type SourceEvent } from "@scrubjay/core";
import { UserError } from "../bridge.ts";
import { createEngine, type EngineOptions } from "./engine.ts";
import { type Item, list, roots } from "./files.ts";
import { NOT_STARTED, STOPPED_ON_FILE, TIMED_OUT } from "./reader.ts";
import { openState } from "./state.ts";
import { fakeDatabase } from "./testing/database.ts";

const dir = mkdtempSync(join(tmpdir(), "engine-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let made = 0;

const event = (id: string): SourceEvent => ({
	type: "record",
	record: importedRecord.parse({
		externalId: id,
		kind: "conversation",
		title: "Kettle",
		startedAt: "2026-03-01T09:00:00Z",
		parts: [{ externalId: "p", role: "user", text: `secret words ${id}` }],
	}),
});

/** An engine over invented files: each name is a session holding one record. */
function setup(names: string[], more: Partial<EngineOptions> = {}) {
	const db = fakeDatabase();
	const path = join(dir, `state-${++made}.json`);
	const files = new Map(names.map((name) => [name, "1"]));
	const broken = new Set<string>();
	const reads: string[] = [];
	const clock = { at: Date.parse("2026-03-02T00:00:00Z") };
	const options = (): EngineOptions => ({
		state: openState(path),
		roots: roots(dir),
		list: async () => ({
			items: [...files].map(
				([p, stamp]): Item => ({ path: p, stamp, modified: 0 }),
			),
			unreadable: 0,
		}),
		read: async ({ path: name }) => {
			reads.push(name);
			return broken.has(name)
				? { error: "The file could not be read." }
				: { events: [event(name)] };
		},
		call: db.call,
		now: () => clock.at,
		...more,
	});
	const engine = createEngine(options());
	const on = () => engine.pause("codex", false);
	const lastError = () =>
		engine.sources().find((s) => s.kind === "codex")?.lastError;
	const saved = () => [...db.records.keys()].sort();
	return {
		db,
		path,
		files,
		broken,
		reads,
		clock,
		options,
		engine,
		on,
		lastError,
		saved,
	};
}

test("nothing is read or sent until the owner turns a source on", async () => {
	const { engine, reads, db } = setup(["a"]);
	expect(engine.sources().map((s) => s.paused)).toEqual([true, true, true]);
	await engine.sync("codex");
	await engine.sync("codex", { asked: true });
	expect([reads, db.calls]).toEqual([[], []]);
});

test("only what changed is read again, across restarts", async () => {
	const { engine, on, reads, files, options, path } = setup(["a", "b"]);
	await on();
	await engine.sync("codex");
	await engine.sync("codex");
	expect(reads).toEqual(["a", "b"]);
	files.set("b", "2");
	await createEngine(options()).sync("codex");
	expect(reads).toEqual(["a", "b", "b"]);
	expect(statSync(path).mode & 0o777).toBe(0o600);
	expect(readFileSync(path, "utf8")).not.toContain("secret words");
});

test("a bad file blocks no other, and is retried on request or change", async () => {
	const { engine, on, reads, broken, files, saved, lastError } = setup([
		"a",
		"b",
		"c",
	]);
	broken.add("b");
	await on();
	await engine.sync("codex");
	expect(saved()).toEqual(["codex/a", "codex/c"]);
	expect(lastError()).toBe("Files with something not saved: 1.");
	reads.length = 0;
	await engine.sync("codex");
	expect(reads).toEqual([]);
	await engine.sync("codex", { asked: true });
	expect(reads).toEqual(["b"]);
	broken.clear();
	files.set("b", "2");
	await engine.sync("codex");
	expect(saved()).toHaveLength(3);
	expect(lastError()).toBeNull();
});

test("a refused record counts as not saved", async () => {
	const { engine, on, db, reads, lastError } = setup(["a"]);
	db.state.poison.add("a");
	await on();
	await engine.sync("codex");
	expect(lastError()).toBe("Files with something not saved: 1.");
	db.state.poison.clear();
	await engine.sync("codex", { asked: true });
	expect(reads).toEqual(["a", "a"]);
	expect(lastError()).toBeNull();
});

test("unreachable: nothing is remembered, and the waits grow", async () => {
	const { engine, on, db, clock, reads, lastError, saved } = setup(["a"]);
	db.state.down = true;
	await on();
	const tries = async (after: number) => {
		clock.at += after;
		const before = reads.length;
		await engine.sync("codex");
		return reads.length > before;
	};
	expect(await tries(0)).toBe(true);
	expect(lastError()).toBe("Can't reach your library. Trying again.");
	expect(await tries(29_000)).toBe(false);
	expect(await tries(1000)).toBe(true);
	expect(await tries(59_000)).toBe(false);
	expect(await tries(1000)).toBe(true);
	db.state.down = false;
	await engine.sync("codex", { asked: true });
	expect(saved()).toEqual(["codex/a"]);
	expect(lastError()).toBeNull();
});

test("a message written for the owner is passed on", async () => {
	const { engine, on, lastError } = setup(["a"], {
		call: async () => {
			throw new UserError("Sign in to sync.");
		},
	});
	await on();
	await engine.sync("codex");
	expect(lastError()).toBe("Sign in to sync.");
});

test("pause stops between files and survives a restart", async () => {
	let paused: Promise<void> | undefined;
	const held = setup(["a", "b"], {
		changed: () => {
			paused = held.engine.pause("codex", true);
		},
	});
	await held.on();
	await held.engine.sync("codex");
	await paused;
	expect(held.reads).toEqual(["a"]);
	const again = createEngine(held.options());
	expect(again.sources().find((s) => s.kind === "codex")?.paused).toBe(true);
});

test("a second request joins the pass under way", async () => {
	const { engine, on, reads } = setup(["a", "b"]);
	await on();
	await Promise.all([engine.sync("codex"), engine.sync("codex")]);
	expect(reads).toEqual(["a", "b"]);
});

test("after quitting nothing more is read", async () => {
	const { engine, on, reads } = setup(["a"]);
	await on();
	engine.stop();
	await engine.sync("codex", { asked: true });
	expect(reads).toEqual([]);
});

test("losing the local memory only pauses and resends", async () => {
	const { engine, on, db, path, options, saved } = setup(["a"]);
	await on();
	await engine.sync("codex");
	writeFileSync(path, "not json");
	const again = createEngine(options());
	expect(again.sources().every((s) => s.paused)).toBe(true);
	await again.pause("codex", false);
	await again.sync("codex");
	expect(saved()).toEqual(["codex/a"]);
	expect(db.read("codex", "a")).toHaveLength(1);
});

test("lists each source's own files, and enters no linked folder", async () => {
	const home = join(dir, "home");
	const at = roots(home);
	const put = (path: string) => {
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, "x");
	};
	put(join(at.claude_code, "proj/s.jsonl"));
	put(join(at.claude_code, "proj/s/subagents/a.jsonl"));
	put(join(at.codex, "2026/03/rollout-a.jsonl.zst"));
	put(join(at.codex, "2026/03/history.jsonl"));
	put(join(at.pocket, "20260301090000/transcript.json"));
	symlinkSync(at.codex, join(at.codex, "loop"));
	const paths = async (kind: keyof typeof at) =>
		(await list(kind, at[kind])).items.map((i) =>
			i.path.slice(at[kind].length + 1),
		);
	expect(await paths("claude_code")).toEqual(["proj/s.jsonl"]);
	expect(await paths("codex")).toEqual(["2026/03/rollout-a.jsonl.zst"]);
	expect(await paths("pocket")).toEqual(["20260301090000"]);
	const before = (await list("pocket", at.pocket)).items[0]?.stamp;
	put(join(at.pocket, "20260301090000/notes.md"));
	expect((await list("pocket", at.pocket)).items[0]?.stamp).not.toBe(before);
	chmodSync(join(at.claude_code, "proj"), 0o000);
	expect(await list("claude_code", at.claude_code)).toEqual({
		items: [],
		unreadable: 1,
	});
	chmodSync(join(at.claude_code, "proj"), 0o700);
	expect(await list("codex", join(home, "none"))).toEqual({
		items: [],
		unreadable: 0,
	});
});

test("a file that changes while it is read is read again", async () => {
	const held = setup(["a"], {
		read: async ({ path: name }) => {
			held.reads.push(name);
			held.files.set(name, "2");
			return { events: [event(name)] };
		},
	});
	await held.on();
	await held.engine.sync("codex");
	await held.engine.sync("codex");
	await held.engine.sync("codex");
	expect(held.reads).toEqual(["a", "a"]);
});

test.each([TIMED_OUT, STOPPED_ON_FILE, NOT_STARTED])(
	"%s is tried again later, with growing gaps",
	async (error) => {
		let ok = false;
		let reads = 0;
		const held = setup(["a"], {
			read: async ({ path: name }) => {
				reads++;
				return ok ? { events: [event(name)] } : { error };
			},
		});
		await held.on();
		const pass = async (after: number) => {
			held.clock.at += after;
			const before = reads;
			await held.engine.sync("codex");
			return reads > before;
		};
		expect(await pass(0)).toBe(true);
		expect(held.lastError()).toBe("Files with something not saved: 1.");
		expect(await pass(29_000)).toBe(false);
		expect(await pass(1000)).toBe(true);
		expect(await pass(59_000)).toBe(false);
		ok = true;
		expect(await pass(1000)).toBe(true);
		expect(held.saved()).toEqual(["codex/a"]);
		expect(held.lastError()).toBeNull();
	},
);

test("a stopped reader is given the file once more at once", async () => {
	let reads = 0;
	const held = setup(["a"], {
		read: async ({ path: name }) =>
			++reads === 1 ? { error: STOPPED_ON_FILE } : { events: [event(name)] },
	});
	await held.on();
	await held.engine.sync("codex");
	expect([reads, held.saved(), held.lastError()]).toEqual([
		2,
		["codex/a"],
		null,
	]);
});

test("what a parser could not read counts, though the rest is saved", async () => {
	const held = setup(["a"], {
		read: async ({ path: name }) => ({
			events: [event(name), { type: "failed", reason: "notes.md" }],
		}),
	});
	await held.on();
	await held.engine.sync("codex");
	expect(held.saved()).toEqual(["codex/a"]);
	expect(held.lastError()).toBe("Files with something not saved: 1.");
});
