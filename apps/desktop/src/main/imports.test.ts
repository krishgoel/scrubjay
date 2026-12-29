import { afterAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildZip } from "../../../../packages/sources/src/testing/zip.ts";
import { createBridge } from "./bridge.ts";
import { createImports } from "./imports.ts";
import { handle } from "./sync/parse.ts";
import { createReader } from "./sync/reader.ts";
import { send as realSend } from "./sync/send.ts";

const root = mkdtempSync(join(tmpdir(), "imports-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const chat = (id: string, text = "hello") => ({
	uuid: id,
	created_at: "2026-03-04T09:00:00Z",
	chat_messages: [
		{
			uuid: `${id}-1`,
			sender: "human",
			created_at: "2026-03-04T09:00:00Z",
			content: [{ type: "text", text }],
		},
	],
});
let files = 0;
const zip = (chats: unknown[], at = root) => {
	const path = join(at, `private-${files++}.zip`);
	const data = JSON.stringify(chats);
	writeFileSync(path, buildZip([{ name: "conversations.json", data }]));
	return path;
};

/** The real reader and parser, without a second process. */
const reader = () =>
	createReader({
		spawn() {
			let message: (data: unknown) => void = () => {};
			return {
				send: (job) => void handle(job, (reply) => message(reply)),
				listen(onMessage) {
					message = onMessage;
				},
				kill() {},
				memory: () => 0,
			};
		},
	});

type Sent = { externalId: string; parts: { text: string }[] };
const done = (saved: boolean, later = 0, refused = 0) => ({
	memory: { records: {} },
	refused,
	later,
	misplaced: 0,
	saved,
});
/** Two records to a call, as `send` might, keeping what is confirmed. */
const send: typeof realSend = async (call, kind, { records }, _, options) => {
	const kept: Record<string, { digest: string }> = {};
	for (let at = 0; at < records.length; at += 2) {
		const batch = records.slice(at, at + 2);
		await call("import_records", { source_kind: kind, records: batch });
		for (const { externalId } of batch) kept[externalId] = { digest: "d" };
		options?.keep?.({ records: kept });
	}
	return done(records.length > 0);
};

function setup(over: Partial<Parameters<typeof createImports>[0]> = {}) {
	const state = {
		account: "a" as string | undefined,
		picked: [] as string[],
		saved: [] as Sent[],
		events: [] as { read: number; done: boolean }[],
		asked: [] as string[],
		details: [] as string[],
		answer: true,
		now: 0,
		changed: 0,
		/** Runs as each batch arrives. */
		during: async () => {},
	};
	const imports = createImports({
		pick: async () => state.picked,
		reader: reader(),
		send,
		call: async (_, args) => {
			await state.during();
			const { records } = args as { records: Sent[] };
			state.saved.push(...records);
			return {
				records: records.map((r) => ({
					externalId: r.externalId,
					result: "added",
				})),
			};
		},
		account: () => state.account,
		emit: (event) => state.events.push(event),
		changed: () => state.changed++,
		now: () => state.now,
		...over,
	});
	const bridge = createBridge({
		handlers: imports.handlers,
		describe: imports.describe,
		confirm: async ({ message, detail }) => {
			state.asked.push(message);
			state.details.push(detail);
			return state.answer;
		},
	});
	const window = {
		url: "app://scrubjay/",
		isMainFrame: true,
		spendInput: () => true,
	};
	const run = (name: string, input: object = {}, sender: object = window) =>
		bridge(sender as typeof window, `sources.${name}`, input);
	const choose = async (...paths: string[]) => {
		state.picked = paths;
		const reply = await run("chooseImport");
		if (!reply.ok) throw new Error(reply.error);
		return (reply.value as { preview: Preview | null }).preview;
	};
	const bring = async (id: string | undefined) => run("importFile", { id });
	return { state, imports, run, choose, bring, window };
}
type Preview = { id: string; chats: number; zips: number; kind: string };
const ENDED = {
	ok: false,
	error: "That preview has ended. Choose the file again.",
} as const;

test("previews without saving, then asks with its own count and saves", async () => {
	const { state, choose, bring } = setup();
	const preview = await choose(
		zip([chat("secret1"), chat("secret2"), chat("secret3")]),
	);
	expect(preview).toMatchObject({
		kind: "claude",
		chats: 3,
		zips: 1,
		from: "2026-03-04T09:00:00.000Z",
		leftOut: [],
		failed: [],
	});
	expect(JSON.stringify(preview)).not.toMatch(/private|hello|secret/);
	expect(state.saved).toEqual([]);
	const reply = await bring(preview?.id);
	expect(reply).toMatchObject({
		ok: true,
		value: { report: { read: 3, added: 3, failed: 0 } },
	});
	expect(state.asked).toEqual(["Import 3 chats from Claude?"]);
	expect(state.saved).toHaveLength(3);
	expect(state.events.map((e) => [e.read, e.done])).toEqual([
		[2, false],
		[3, false],
		[3, true],
	]);
	expect(state.changed).toBe(1);
});

test("the page supplies no path, and needs a real input for both", async () => {
	const { state, run, choose, window } = setup();
	const path = zip([chat("c")]);
	const preview = await choose(path);
	for (const input of [{ path }, { id: preview?.id, path }])
		expect((await run("importFile", input)).ok).toBe(false);
	expect((await run("chooseImport", { path })).ok).toBe(false);
	const idle = { ...window, spendInput: () => false };
	for (const [name, input] of [
		["chooseImport", {}],
		["importFile", { id: preview?.id }],
	] as const)
		expect(await run(name, input, idle)).toEqual({
			ok: false,
			error: "Not allowed.",
		});
	expect(state.asked).toEqual([]);
	expect(state.saved).toEqual([]);
});

test("saying no to the question saves nothing and keeps the preview", async () => {
	const { state, choose, bring } = setup();
	const preview = await choose(zip([chat("c")]));
	state.answer = false;
	expect((await bring(preview?.id)).ok).toBe(false);
	expect(state.saved).toEqual([]);
	state.answer = true;
	expect((await bring(preview?.id)).ok).toBe(true);
});

test.each([
	["used once", async () => {}, true],
	[
		"for another account",
		async (s: Setup) => void Object.assign(s.state, { account: "b" }),
		false,
	],
	["after sign-out", async (s: Setup) => s.imports.cancel(), false],
	[
		"after cancel",
		async (s: Setup) => void (await s.run("cancelImport")),
		false,
	],
	["after choosing again", async (s: Setup) => void (await s.choose()), false],
	[
		"after 30 minutes",
		async (s: Setup) => void Object.assign(s.state, { now: 1_800_000 }),
		false,
	],
])("a handle is no good %s", async (_, spoil, first) => {
	const all = setup();
	const preview = await all.choose(zip([chat("c")]));
	await spoil(all);
	if (first) expect((await all.bring(preview?.id)).ok).toBe(true);
	const saved = all.state.saved.length;
	expect(await all.bring(preview?.id)).toEqual(ENDED);
	expect(all.state.saved).toHaveLength(saved);
});
type Setup = ReturnType<typeof setup>;

test("a made-up or missing handle is refused, and handles differ", async () => {
	const { choose, bring } = setup();
	const path = zip([chat("c")]);
	const first = await choose(path);
	const second = await choose(path);
	expect(second?.id).not.toBe(first?.id);
	expect(second?.id).toMatch(/^[0-9a-f-]{36}$/);
	for (const id of [first?.id, "1"]) expect(await bring(id)).toEqual(ENDED);
	expect((await bring(undefined)).ok).toBe(false);
});

test.each([
	["grew", (path: string) => writeFileSync(path, "x", { flag: "a" })],
	["was touched", (path: string) => utimesSync(path, 1, 1)],
	[
		"was swapped for another",
		(path: string) => renameSync(zip([chat("other")]), path),
	],
	["is gone", (path: string) => rmSync(path)],
])("a file that %s since the preview is not imported", async (_, spoil) => {
	const { state, choose, bring } = setup();
	const path = zip([chat("c")]);
	const preview = await choose(path);
	spoil(path);
	expect(await bring(preview?.id)).toEqual({
		ok: false,
		error: "The file changed since the preview. Choose it again.",
	});
	expect(state.saved).toEqual([]);
	expect(state.asked).toEqual([]);
});

test("a file swapped while the question is open is not imported", async () => {
	const { state, choose, bring } = setup();
	const path = zip([chat("c")]);
	const preview = await choose(path);
	Object.defineProperty(state, "answer", {
		get: () => {
			utimesSync(path, 1, 1);
			return true;
		},
	});
	expect((await bring(preview?.id)).ok).toBe(false);
	expect(state.saved).toEqual([]);
});

test.each([
	["cancel", async (s: Setup) => void (await s.run("cancelImport"))],
	["sign-out or quitting", async (s: Setup) => s.imports.cancel()],
	[
		"another account",
		async (s: Setup) => void Object.assign(s.state, { account: "b" }),
	],
])("%s stops an import after the batch being sent", async (_, stop) => {
	const all = setup();
	const preview = await all.choose(
		zip(["1", "2", "3", "4"].map((i) => chat(i))),
	);
	all.state.during = async () => {
		all.state.during = async () => {};
		await stop(all);
	};
	expect(await all.bring(preview?.id)).toEqual({
		ok: false,
		error:
			"Import stopped. What was saved stays; import the same file again to finish.",
	});
	expect(all.state.saved).toHaveLength(2);
	expect(all.state.events.at(-1)?.done).toBe(true);
});

test("only one import runs at a time", async () => {
	const all = setup();
	const preview = await all.choose(zip([chat("c")]));
	let finish = () => {};
	all.state.during = () => new Promise((done) => (finish = done));
	const first = all.bring(preview?.id);
	await Bun.sleep(5);
	expect(await all.run("chooseImport")).toEqual({
		ok: false,
		error: "An import is already running.",
	});
	finish();
	expect((await first).ok).toBe(true);
});

test("cancel while the file is read gives no preview", async () => {
	const all = setup();
	all.state.picked = [zip([chat("c")])];
	const reading = all.run("chooseImport");
	await all.run("cancelImport");
	expect(await reading).toEqual({ ok: true, value: { preview: null } });
});

test("a closed picker is no preview, and nobody signed out may choose", async () => {
	const { state, choose } = setup();
	expect(await choose()).toBeNull();
	state.account = undefined;
	expect(choose(zip([chat("c")]))).rejects.toThrow("Sign in to import.");
});

test("the same file twice counts once", async () => {
	const { choose } = setup();
	const path = zip([chat("c")]);
	expect(await choose(path, path)).toMatchObject({ zips: 1, chats: 1 });
});

test("the question says how many whole files could not be read", async () => {
	const { state, choose, bring } = setup();
	const junk = join(root, `private-junk-${files++}.zip`);
	writeFileSync(junk, "not a zip");
	const preview = await choose(zip([chat("c")]), junk);
	expect(preview?.chats).toBe(1);
	expect((await bring(preview?.id)).ok).toBe(true);
	expect(state.details).toEqual([
		"They are added to your library. 1 whole file couldn't be read, so chats may be missing.",
	]);
});

test("a file swapped while it is read again is not imported", async () => {
	const real = reader();
	let path = "";
	let reads = 0;
	const { state, choose, bring } = setup({
		reader: {
			async read(job) {
				const result = await real.read(job);
				if (++reads === 2) utimesSync(path, 1, 1);
				return result;
			},
			close: real.close,
		},
	});
	path = zip([chat("c")]);
	const preview = await choose(path);
	expect((await bring(preview?.id)).ok).toBe(false);
	expect(state.saved).toEqual([]);
});

test("a path turned into a link after the preview is not followed", async () => {
	const { state, choose, bring } = setup();
	const path = zip([chat("c")]);
	const preview = await choose(path);
	const elsewhere = zip([chat("other")]);
	rmSync(path);
	symlinkSync(elsewhere, path);
	expect((await bring(preview?.id)).ok).toBe(false);
	expect(state.saved).toEqual([]);
});

test("the app's own send saves what was previewed", async () => {
	const calls: string[] = [];
	const { choose, bring, state } = setup({
		send: realSend,
		call: async (name, args) => {
			calls.push(name);
			if (name === "import_state") return [];
			const { records } = args as { records: Sent[] };
			return {
				records: records.map((r) => ({
					externalId: r.externalId,
					result: "added",
				})),
			};
		},
	});
	const preview = await choose(zip([chat("c"), chat("d")]));
	expect(await bring(preview?.id)).toMatchObject({
		value: { report: { read: 2, added: 2, failed: 0 } },
	});
	expect(calls).toContain("import_records");
	expect(state.events.at(-1)).toMatchObject({ read: 2, done: true });
});

test("files that cannot be one export are refused in plain words", async () => {
	const { choose } = setup();
	const elsewhere = join(root, "elsewhere");
	mkdirSync(elsewhere);
	const one = zip([chat("c")]);
	const loose = join(root, "conversations.json");
	writeFileSync(loose, "[]");
	const junk = join(root, "junk.zip");
	writeFileSync(junk, "not a zip");
	for (const [paths, error] of [
		[[one, zip([chat("d")], elsewhere)], "Choose files from one folder."],
		[[loose], "That export is already unzipped. Choose the ZIP."],
		[[junk], "That file is not a ZIP, or it is damaged."],
		[[join(root, "gone.zip")], "That file could not be opened."],
	] as const)
		expect(choose(...paths)).rejects.toThrow(error);
});

test.each([
	"This file needs too much memory to read.",
	"This file holds too much to import at once.",
	"Reading this file took too long.",
])("%s says what to do", async (error) => {
	const { choose } = setup({
		reader: { read: async () => ({ error }), close() {} },
	});
	expect(choose(zip([chat("c")]))).rejects.toThrow("split into parts");
});

test("what was not saved is said, and not as a failure", async () => {
	const { choose, bring } = setup({
		send: async (call, _kind, { records }, _memory, options) => {
			await call("import_records", { records: records.slice(0, 1) });
			options?.keep?.({ records: { c: { digest: "d" } } });
			return done(true, 1);
		},
	});
	const preview = await choose(zip([chat("c"), chat("d")]));
	expect(await bring(preview?.id)).toEqual({
		ok: false,
		error: "1 saved, 1 not saved yet. Import the same file again to finish.",
	});
});

test("a partly read export is sent as partial, and refusals are counted", async () => {
	const partials: boolean[] = [];
	const { state, choose, bring } = setup({
		send: async (_, __, { records }, ___, options) => {
			partials.push(!!options?.partial);
			return done(false, 0, records.length);
		},
	});
	const whole = await choose(zip([chat("c")]));
	await bring(whole?.id);
	const part = await choose(zip([chat("c"), { chat_messages: 5 }]));
	const reply = await bring(part?.id);
	expect(partials).toEqual([false, true]);
	expect(state.changed).toBe(0);
	expect(reply).toMatchObject({ value: { report: { added: 0, failed: 2 } } });
});

test.each([
	["added", "updated", { added: 1, updated: 0, unchanged: 0 }],
	["unchanged", "updated", { added: 0, updated: 1, unchanged: 0 }],
	["updated", "unchanged", { added: 0, updated: 1, unchanged: 0 }],
	["unchanged", "unchanged", { added: 0, updated: 0, unchanged: 1 }],
])("a chat sent in pieces, %s then %s, counts once", async (a, b, counts) => {
	const answers = [a, b];
	const { choose, bring } = setup({
		call: async () => ({
			records: [{ externalId: "c", result: answers.shift() }],
		}),
		send: async (call) => {
			await call("import_records", {});
			await call("import_records", {});
			return done(true);
		},
	});
	const preview = await choose(zip([chat("c")]));
	expect(await bring(preview?.id)).toMatchObject({
		value: { report: counts },
	});
});

test("cancel while the picker is open reads nothing", async () => {
	let read = 0;
	let close = (_: string[]) => {};
	const { run } = setup({
		pick: () => new Promise((done) => (close = done)),
		reader: {
			read: async () => ({ error: `${++read}` }),
			close() {},
		},
	});
	const choosing = run("chooseImport");
	await run("cancelImport");
	close([zip([chat("c")])]);
	expect(await choosing).toEqual({ ok: true, value: { preview: null } });
	expect(read).toBe(0);
});

test("cancel ends a read under way, and says nothing of it", async () => {
	let stop = () => {};
	const { run, state } = setup({
		reader: {
			read: () =>
				new Promise((done) => {
					stop = () => done({ error: "Reading was stopped." });
				}),
			close: () => stop(),
		},
	});
	state.picked = [zip([chat("c")])];
	const choosing = run("chooseImport");
	await Bun.sleep(5);
	await run("cancelImport");
	expect(await choosing).toEqual({ ok: true, value: { preview: null } });
});

test("a file with no chats is not asked about", async () => {
	const { state, choose, bring } = setup();
	const preview = await choose(zip([{ uuid: "c", chat_messages: [] }]));
	expect(preview?.chats).toBe(0);
	expect(await bring(preview?.id)).toEqual({
		ok: false,
		error: "There is nothing to import in that file.",
	});
	expect(state.asked).toEqual([]);
});

test("chats saved with messages out of order are said", async () => {
	const { choose, bring } = setup({
		send: async () => ({ ...done(true), misplaced: 2 }),
	});
	const preview = await choose(zip([chat("c")]));
	expect(await bring(preview?.id)).toMatchObject({ value: { misplaced: 2 } });
});

test("an import counts as work while it reads and saves, and not after", async () => {
	const seen: string[] = [];
	const { state, imports, choose, bring } = setup();
	state.during = async () => {
		seen.push(...imports.running().map((work) => work.doing));
	};
	const preview = await choose(zip([chat("c")]));
	expect(imports.running()).toEqual([]);
	await bring(preview?.id);
	expect(seen).toContain("importing your Claude export");
	expect(imports.running()).toEqual([]);
});
