import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importedRecord } from "@scrubjay/core";
import { createBridge } from "../bridge.ts";
import { createSync } from "./app.ts";
import { fakeDatabase } from "./testing/database.ts";

const dir = mkdtempSync(join(tmpdir(), "sync-app-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let made = 0;
const A = "https://a.example.invalid";
const B = "https://b.example.invalid";

/** Sync over one invented Codex file, behind the real bridge. */
function setup({
	home = join(dir, `${++made}`),
	built = A as string | null,
	db = fakeDatabase(),
	read = async () => {},
} = {}) {
	const data = join(home, "data");
	mkdirSync(join(home, ".codex/sessions"), { recursive: true });
	mkdirSync(data, { recursive: true });
	writeFileSync(join(home, ".codex/sessions/rollout-a.jsonl"), "x");
	const who = {
		email: "a@example.invalid" as string | null,
		project: built ?? A,
	};
	const events: string[] = [];
	let ending = false;
	let passes = 0;
	const record = importedRecord.parse({
		externalId: "a",
		kind: "conversation",
		title: "Kettle",
		startedAt: "2026-03-01T09:00:00Z",
		parts: [{ externalId: "p", role: "user", text: "words" }],
	});
	const sync = createSync({
		home,
		data,
		owner: () => who.email,
		project: () => who.project,
		built,
		call: db.call,
		emit: (name: string, value: unknown) => {
			events.push(name);
			if (name === "sync.progress" && (value as { done: boolean }).done)
				ending = true;
			// The app says the data changed once a pass is over and saved.
			if (name === "data.changed" && ending) {
				ending = false;
				passes++;
			}
		},
		reader: {
			read: async () => {
				await read();
				return { events: [{ type: "record", record }] };
			},
			close: () => {
				events.push("closed");
			},
		},
	});
	const bridge = createBridge({
		handlers: sync.handlers,
		describe: {},
		confirm: async () => true,
	});
	const window = { url: "app://scrubjay/", isMainFrame: true };
	const click = { ...window, spendInput: () => true };
	const call = (name: string, input: unknown = {}, sender = click) =>
		bridge(sender, name, input);
	const listed = async () => {
		const reply = await call("sources.list");
		return (reply as { value: { sources: Record<string, unknown>[] } }).value
			.sources;
	};
	const codex = async () => (await listed()).find((s) => s.kind === "codex");
	/** Until `count` passes are over. With none, long enough to start one. */
	const settle = async (count = 0) => {
		const late = Date.now() + 5000;
		if (!count) return Bun.sleep(30);
		while (passes < count) {
			if (Date.now() > late) throw new Error("No pass ended.");
			await Bun.sleep(5);
		}
	};
	return {
		home,
		db,
		data,
		who,
		events,
		sync,
		call,
		listed,
		codex,
		window,
		settle,
	};
}
const resume = { kind: "codex", paused: false };

// Turning a source on uploads files, so no script can do it.
test("a source cannot be turned on without a click", async () => {
	const { call, window, codex, db, settle } = setup();
	for (const spendInput of [undefined, () => false]) {
		const reply = await call("sources.pause", resume, {
			...window,
			spendInput: spendInput as () => boolean,
		});
		expect(reply).toEqual({ ok: false, error: "Not allowed." });
	}
	await settle();
	expect((await codex())?.paused).toBe(true);
	expect(db.calls).toEqual([]);
});

test("nothing starts by itself; turning one on syncs it", async () => {
	const { sync, call, listed, codex, db, events, settle } = setup();
	sync.start();
	await settle();
	expect((await listed()).map((s) => [s.kind, s.paused])).toEqual([
		["claude_code", true],
		["codex", true],
		["pocket", true],
	]);
	expect(db.calls).toEqual([]);
	expect(await call("sources.pause", resume)).toMatchObject({ ok: true });
	await settle(1);
	expect(db.records.size).toBe(1);
	expect((await codex())?.lastSyncedAt).not.toBeNull();
	expect(events).toContain("sync.progress");
	expect(events.at(-1)).toBe("data.changed");
	sync.stop();
	expect(events.at(-1)).toBe("closed");
});

test("a source that cannot run takes a pause and does nothing", async () => {
	const { call, db } = setup();
	for (const kind of ["chatgpt", "claude", "grok", "littlebird", "wispr"]) {
		expect(await call("sources.sync", { kind })).toMatchObject({ ok: true });
		expect(await call("sources.pause", { kind, paused: true })).toMatchObject({
			ok: true,
		});
	}
	expect(db.calls).toEqual([]);
});

test("signed out, turning on and syncing say so", async () => {
	const { call, who, codex } = setup();
	who.email = null;
	const said = {
		ok: false as const,
		error: "You're signed out. Sign in again.",
	};
	expect(await call("sources.pause", resume)).toEqual(said);
	expect(await call("sources.sync", { kind: "codex" })).toEqual(said);
	expect((await codex())?.paused).toBe(true);
});

test("a pause that cannot be saved says so", async () => {
	const { call, data, settle } = setup();
	await call("sources.pause", resume);
	await settle(1);
	chmodSync(data, 0o500);
	const reply = await call("sources.pause", { kind: "codex", paused: true });
	chmodSync(data, 0o700);
	expect(reply).toEqual({
		ok: false,
		error:
			"Couldn't save the pause, so this source may start again after a restart. Check the disk.",
	});
});

test("a full disk is not reported as a lost library", async () => {
	const { call, data, codex, settle } = setup();
	await call("sources.pause", resume);
	await settle(1);
	chmodSync(data, 0o500);
	await call("sources.sync", { kind: "codex" });
	await settle(2);
	chmodSync(data, 0o700);
	expect((await codex())?.lastError).toBe(
		"Couldn't save on this Mac. Check that the disk isn't full.",
	);
});

test("a source that cannot be saved as on stays off", async () => {
	const { call, data, codex, db, settle } = setup();
	chmodSync(data, 0o500);
	const reply = await call("sources.pause", resume);
	chmodSync(data, 0o700);
	await settle();
	expect(reply).toMatchObject({ ok: false });
	expect((await codex())?.paused).toBe(true);
	expect(db.calls).toEqual([]);
});

test("another project starts with everything off and nothing remembered", async () => {
	const { who, call, codex, db, settle } = setup();
	await call("sources.pause", resume);
	await settle(1);
	who.project = B;
	const sent = db.calls.length;
	expect((await codex())?.paused).toBe(true);
	await call("sources.sync", { kind: "codex" });
	await settle();
	expect(db.calls.length).toBe(sent);
	// Turned on there, the file the first project has is sent again.
	await call("sources.pause", resume);
	await settle(2);
	expect(db.calls.length).toBeGreaterThan(sent);
});

test("a pass under way stops when the project changes", async () => {
	let move = () => {};
	const { who, call, db, settle } = setup({ read: async () => move() });
	move = () => {
		who.project = B;
	};
	await call("sources.pause", resume);
	await settle(1);
	expect(db.calls).toEqual([]);
});

/** Sync on for the built server, saved as versions without projects did. */
async function before() {
	const first = setup();
	await first.call("sources.pause", resume);
	await first.settle(1);
	const file = join(first.data, "sync.json");
	const state = JSON.parse(readFileSync(file, "utf8"));
	const [kept] = Object.values(state.accounts);
	state.accounts = { "a@example.invalid": kept };
	writeFileSync(file, JSON.stringify(state));
	return first;
}

test("state with no project stays with the built-in server, untouched", async () => {
	const first = await before();
	const sent = first.db.calls.length;
	const again = setup({ home: first.home, db: first.db });
	expect((await again.codex())?.paused).toBe(false);
	again.sync.start();
	await again.settle(1);
	expect(again.db.calls.length).toBe(sent);
	again.sync.stop();
});

test("state with no project means nothing to a build without a server", async () => {
	const first = await before();
	const again = setup({ home: first.home, built: null });
	expect((await again.codex())?.paused).toBe(true);
	await again.call("sources.sync", { kind: "codex" });
	await again.settle();
	expect(again.db.calls).toEqual([]);
});
