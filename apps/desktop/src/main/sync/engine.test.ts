import { afterAll, expect, test } from "bun:test";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importedRecord, type SourceEvent } from "@scrubjay/core";
import { SignedOut } from "../auth/signed-out.ts";
import { UserError } from "../bridge.ts";
import { TooSlow } from "../library/database.ts";
import { createEngine, type EngineOptions } from "./engine.ts";
import { type Item, roots } from "./files.ts";
import { NOT_A_FILE, OUTSIDE } from "./open.ts";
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

/** One chat too long for one call. */
const long: SourceEvent = {
	type: "record",
	record: importedRecord.parse({
		externalId: "a",
		kind: "conversation",
		title: "Kettle",
		startedAt: "2026-03-01T09:00:00Z",
		parts: Array.from({ length: 5000 }, (_, n) => ({
			externalId: `p${n}`,
			role: "user",
			text: "words",
		})),
	}),
};

type Engine = ReturnType<typeof createEngine>;

/** An engine over invented files: each name is a session holding one record. */
function setup(names: string[], more: Partial<EngineOptions> = {}) {
	const db = fakeDatabase();
	const path = join(dir, `state-${++made}.json`);
	const files = new Map(names.map((name) => [name, "1"]));
	const broken = new Set<string>();
	const reads: string[] = [];
	const clock = { at: Date.parse("2026-03-02T00:00:00Z") };
	const who: { id: string | undefined } = { id: "owner-a" };
	const options = (): EngineOptions => ({
		state: openState(path),
		roots: roots(dir),
		list: async () => ({
			items: [...files].map(
				([p, stamp]): Item => ({ path: p, root: dir, stamp, modified: 0 }),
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
		account: () => who.id,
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
		who,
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

const meeting = (turns: number, title = "Kettle"): SourceEvent => ({
	type: "record",
	record: importedRecord.parse({
		externalId: "m",
		kind: "meeting",
		title,
		startedAt: "2026-03-01T09:00:00Z",
		parts: Array.from({ length: turns }, (_, n) => ({
			externalId: `p${n}`,
			role: "speaker",
			text: `words ${n}`,
		})),
	}),
});

test("each account has its own memory, and starts paused", async () => {
	const { engine, on, who, db, reads } = setup(["a"]);
	await on();
	await engine.sync("codex");
	who.id = "owner-b";
	expect(engine.sources().every((source) => source.paused)).toBe(true);
	await engine.sync("codex", { asked: true });
	expect(reads).toEqual(["a"]);
	await on();
	await engine.sync("codex");
	expect(db.calls).toHaveLength(2);
	who.id = "owner-a";
	await engine.sync("codex");
	expect(db.calls).toHaveLength(2);
});

test("signed out, nothing is read, and a pause reaches every account", async () => {
	const { engine, on, who, reads } = setup(["a"]);
	await on();
	who.id = undefined;
	await engine.sync("codex", { asked: true });
	await engine.pause("codex", true);
	await engine.pause("claude_code", false);
	who.id = "owner-a";
	expect(engine.sources().map((source) => source.paused)).toEqual([
		true,
		true,
		true,
	]);
	expect(reads).toEqual([]);
});

test("a change of account mid-pass stops it without an error", async () => {
	const held = setup(["a", "b"], {
		changed: () => {
			held.who.id = "owner-b";
		},
	});
	await held.on();
	await held.engine.sync("codex");
	held.who.id = "owner-a";
	expect(held.reads).toEqual(["a"]);
	expect(held.lastError()).toBeNull();
});

test("the newest file holding a meeting is the one that is sent", async () => {
	const held = setup([], {
		list: async () => ({
			items: [
				{ path: "new", root: dir, stamp: "1", modified: 2 },
				{ path: "old", root: dir, stamp: "1", modified: 1 },
			],
			unreadable: 0,
		}),
		read: async ({ path: name }) => ({
			events: [meeting(name === "new" ? 4 : 2)],
		}),
	});
	await held.engine.pause("pocket", false);
	await held.engine.sync("pocket");
	expect(held.db.read("pocket", "m")).toHaveLength(4);
	expect(held.db.calls).toHaveLength(1);
});

test("what was too slow is tried again, though its file is unchanged", async () => {
	let slow = true;
	const db = fakeDatabase();
	const held = setup(["a"], {
		call: async (name, args) => {
			if (slow && name === "import_records") throw new TooSlow("slow");
			return db.call(name, args);
		},
	});
	await held.on();
	await held.engine.sync("codex");
	expect(held.lastError()).toBe("Files not saved yet: 1.");
	slow = false;
	await held.engine.sync("codex");
	expect(db.records.size).toBe(0);
	held.clock.at += 30_000;
	await held.engine.sync("codex");
	expect(db.records.size).toBe(1);
	expect(held.lastError()).toBeNull();
});

test("sync now does not wait to try what was too slow", async () => {
	let slow = true;
	const db = fakeDatabase();
	const held = setup(["a"], {
		call: async (name, args) => {
			if (slow && name === "import_records") throw new TooSlow("slow");
			return db.call(name, args);
		},
	});
	await held.on();
	await held.engine.sync("codex");
	slow = false;
	await held.engine.sync("codex", { asked: true });
	expect(db.records.size).toBe(1);
});

test("an account changed during a send costs no error and no wait", async () => {
	let switching = true;
	const db = fakeDatabase();
	const held = setup(["a"], {
		call: async (name, args) => {
			if (switching) held.who.id = "owner-b";
			return db.call(name, args);
		},
	});
	await held.on();
	await held.engine.sync("codex");
	switching = false;
	held.who.id = "owner-a";
	expect(held.lastError()).toBeNull();
	await held.engine.sync("codex");
	expect(db.records.size).toBe(1);
});

test("files are read again once the parsers change", async () => {
	const { engine, on, reads, path, options } = setup(["a"]);
	await on();
	await engine.sync("codex");
	const saved = JSON.parse(readFileSync(path, "utf8"));
	writeFileSync(path, JSON.stringify({ ...saved, parsers: 0 }));
	await createEngine(options()).sync("codex");
	expect(reads).toEqual(["a", "a"]);
});

test("a partly read meeting hides nothing, and is sent whole once read", async () => {
	let turns = 3;
	let bad = false;
	const held = setup(["a"], {
		read: async () => ({
			events: bad
				? [meeting(turns), { type: "failed", reason: "meta.json" }]
				: [meeting(turns, "Named")],
		}),
	});
	const title = () => held.db.records.get("codex/m")?.title;
	const pass = async () => {
		held.clock.at += 21_600_000;
		await held.engine.sync("codex");
	};
	await held.on();
	bad = true;
	// Nothing is stored, so what could be read is better than nothing.
	await pass();
	expect([held.db.read("codex", "m").length, title()]).toEqual([3, "Kettle"]);
	turns = 1;
	held.files.set("a", "2");
	await pass();
	expect(held.db.read("codex", "m")).toHaveLength(3);
	expect(held.lastError()).toBe("Files with something not saved: 1.");
	// Read well again, with the file's size and time as they were.
	turns = 3;
	bad = false;
	await pass();
	expect(title()).toBe("Named");
	expect(held.lastError()).toBeNull();
});

test("a long chat cut off by a lost connection resumes where it was", async () => {
	const db = fakeDatabase();
	let imports = 0;
	const held = setup(["a"], {
		read: async () => ({ events: [long] }),
		call: async (name, args) => {
			if (name === "import_records" && ++imports === 2)
				throw new Error("offline");
			return db.call(name, args);
		},
	});
	await held.on();
	await held.engine.sync("codex");
	held.clock.at += 30_000;
	await createEngine(held.options()).sync("codex");
	expect(db.calls.map((c) => c.parts)).toEqual([2000, 2000, 1000]);
});

test.each([
	["quitting", (engine: Engine) => Promise.resolve(engine.stop())],
	["pausing", (engine: Engine) => engine.pause("codex", true)],
])("%s during a long chat sends nothing more", async (_, halt) => {
	const db = fakeDatabase();
	let sent = 0;
	const held = setup(["a"], {
		read: async () => ({ events: [long] }),
		call: async (name, args) => {
			const out = await db.call(name, args);
			if (name === "import_records" && ++sent === 1) await halt(held.engine);
			return out;
		},
		progress: (event) => done.push(event.done),
	});
	const done: boolean[] = [];
	await held.on();
	await held.engine.sync("codex");
	expect(db.calls.map((c) => c.parts)).toEqual([2000]);
	expect(done).toEqual([true]);
	expect(held.lastError()).toBeNull();
	// What was confirmed is kept for the next time.
	await createEngine({ ...held.options(), call: db.call }).pause(
		"codex",
		false,
	);
	await createEngine({ ...held.options(), call: db.call }).sync("codex");
	expect(db.calls.map((c) => c.parts)).toEqual([2000, 2000, 1000]);
});

test("sync now during a pass still retries what had failed", async () => {
	const { engine, on, broken, files, saved } = setup(["a", "b"]);
	broken.add("a");
	await on();
	await engine.sync("codex");
	broken.delete("a");
	files.set("b", "2");
	const pass = engine.sync("codex");
	await engine.sync("codex", { asked: true });
	expect(saved()).toEqual(["codex/a", "codex/b"]);
	await pass;
});

test.each([OUTSIDE, NOT_A_FILE])(
	"a path refused with %o waits for the file to change",
	async (error) => {
		const reads: string[] = [];
		const held = setup(["a"], {
			read: async ({ path }) => {
				reads.push(path);
				return { error };
			},
		});
		await held.on();
		await held.engine.sync("codex");
		held.clock.at += 1e9;
		await held.engine.sync("codex");
		await held.engine.sync("codex", { asked: true });
		expect(reads).toEqual(["a"]);
		held.files.set("a", "2");
		await held.engine.sync("codex");
		expect(reads).toEqual(["a", "a"]);
	},
);

test("a listing that never ends costs only its own source", async () => {
	let listings = 0;
	const held = setup(["a"], {
		listTimeoutMs: 20,
		list: async (kind) => {
			if (kind !== "codex") return { items: [], unreadable: 0 };
			listings++;
			return new Promise(() => {});
		},
	});
	await held.on();
	await held.engine.pause("pocket", false);
	await held.engine.sync("codex");
	expect(held.lastError()).toBe("Listing these files took too long.");
	await held.engine.sync("pocket");
	const pocket = held.engine.sources().find((s) => s.kind === "pocket");
	expect(pocket?.lastSyncedAt).not.toBeNull();
	// The stuck one is waited on again, not started again.
	await held.engine.sync("codex", { asked: true });
	expect(listings).toBe(1);
});

test("a thread split over two files arrives in order", async () => {
	const half = (from: number): SourceEvent => ({
		type: "record",
		record: importedRecord.parse({
			externalId: "a",
			kind: "conversation",
			title: "Kettle",
			startedAt: "2026-03-01T09:00:00Z",
			parts: [from, from + 1].map((n) => ({
				externalId: `p${n}`,
				role: "user",
				text: "words",
			})),
		}),
	});
	const held = setup([], {
		list: async () => ({
			items: [
				{ path: "late", root: dir, stamp: "1", modified: 2 },
				{ path: "early", root: dir, stamp: "1", modified: 1 },
			],
			unreadable: 0,
		}),
		read: async ({ path }) => ({ events: [half(path === "early" ? 0 : 2)] }),
	});
	await held.on();
	await held.engine.sync("codex");
	const order = held.db.read("codex", "a").map((p) => p.externalId);
	expect(order).toEqual(["p0", "p1", "p2", "p3"]);
});

test("signing out during a call is no failure, and costs no wait", async () => {
	const held = setup(["a"], {
		call: async () => {
			held.who.id = undefined;
			throw new UserError("Sign in to sync.");
		},
	});
	await held.on();
	await held.engine.sync("codex");
	held.who.id = "owner-a";
	expect(held.lastError()).toBeNull();
	await held.engine.sync("codex");
	expect(held.reads).toEqual(["a", "a"]);
});

test("one account's wait does not delay another", async () => {
	const held = setup(["a"], {
		call: async () => {
			throw new Error("offline");
		},
	});
	await held.on();
	await held.engine.sync("codex");
	held.who.id = "owner-b";
	await held.on();
	await held.engine.sync("codex");
	expect(held.reads).toEqual(["a", "a"]);
});

test.each([0, 1])(
	"a file that always fails, at %i, blocks no other",
	async (at) => {
		const names = ["a", "b", "c"];
		// Conversations go oldest first, which with equal times is the listing's order.
		const bad = names[at] as string;
		const db = fakeDatabase();
		let down = true;
		const held = setup(names, {
			call: async (name, args) => {
				if (down && JSON.stringify(args).includes(`"${bad}"`))
					throw new Error("internal error");
				return db.call(name, args);
			},
		});
		await held.on();
		await held.engine.sync("codex");
		expect(db.records.size).toBe(2);
		expect(held.lastError()).toBe("Files not saved yet: 1.");
		down = false;
		held.clock.at += 30_000;
		await held.engine.sync("codex");
		expect(db.records.size).toBe(3);
	},
);

test("three failures in a row end the pass", async () => {
	const held = setup(["a", "b", "c", "d"], {
		call: async () => {
			throw new Error("offline");
		},
	});
	await held.on();
	await held.engine.sync("codex");
	expect(held.reads).toEqual(["a", "b", "c"]);
	expect(held.lastError()).toBe("Can't reach your library. Trying again.");
});

test("a lost sign-in ends the pass at once", async () => {
	const held = setup(["a", "b"], {
		call: async () => {
			throw new SignedOut();
		},
	});
	await held.on();
	await held.engine.sync("codex");
	expect(held.reads).toEqual(["a"]);
});

test("quitting during a read says nothing about the file", async () => {
	let quit = true;
	const held = setup(["a"], {
		read: async () => {
			if (!quit) return { events: [event("a")] };
			held.engine.stop();
			return { error: "Reading was stopped." };
		},
	});
	await held.on();
	await held.engine.sync("codex");
	quit = false;
	await createEngine(held.options()).sync("codex");
	expect(held.saved()).toEqual(["codex/a"]);
});

test("empty sessions between uploads do not keep an offline pass going", async () => {
	const held = setup(["a", "x", "b", "y", "c", "d"], {
		read: async ({ path }) => {
			held.reads.push(path);
			return { events: path > "w" ? [] : [event(path)] };
		},
		call: async () => {
			throw new Error("offline");
		},
	});
	await held.on();
	await held.engine.sync("codex");
	expect(held.reads).toEqual(["a", "x", "b", "y", "c"]);
});

test("nothing runs until turning a source on has been saved", async () => {
	const { engine, reads } = setup(["a"]);
	const turning = engine.pause("codex", false);
	await engine.sync("codex", { asked: true });
	expect(reads).toEqual([]);
	await turning;
});

test("a source that could not be saved as on is not left on by an earlier write", async () => {
	const kept = openState(join(tmpdir(), "scrubjay-never-written", "sync.json"));
	const source = kept.source("a@example.com", "codex");
	let disk = source.paused;
	let writes = 0;
	const state = {
		...kept,
		// The first was already waiting when the source was turned on.
		save: async () => {
			if (++writes === 1) throw new Error("full");
			disk = source.paused;
		},
	};
	const { engine } = setup(["a"], { state, account: () => "a@example.com" });
	const turning = engine.pause("codex", false);
	disk = source.paused;
	await expect(turning).rejects.toThrow("full");
	expect([source.paused, disk]).toEqual([true, true]);
});

test("a pass counts as work only while something new is read or sent", async () => {
	const seen: unknown[] = [];
	let engine: ReturnType<typeof createEngine> | undefined;
	const listing = () => seen.push(engine?.working());
	const db = fakeDatabase();
	const one = setup(["a"], {
		call: async (name, args) => {
			listing();
			return db.call(name, args);
		},
	});
	engine = one.engine;
	await one.on();
	await engine.sync("codex");
	expect(seen.length).toBeGreaterThan(0);
	for (const working of seen) expect(working).toEqual(["codex"]);
	expect(engine.working()).toEqual([]);
	// The five-minute check that finds nothing new.
	const looking: unknown[] = [];
	const still = setup(["a"], {
		state: openState(one.path),
		list: async () => {
			looking.push(still.engine.working());
			return {
				items: [{ path: "a", root: dir, stamp: "1", modified: 0 }],
				unreadable: 0,
			};
		},
	});
	await still.engine.sync("codex");
	expect([looking, still.reads, still.engine.working()]).toEqual([
		[[]],
		[],
		[],
	]);
});
