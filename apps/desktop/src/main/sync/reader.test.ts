import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	fstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { buildZip } from "../../../../../packages/sources/src/testing/zip.ts";
import { openInside, readInside, unzstd } from "./open.ts";
import { handle } from "./parse.ts";
import type { Job, Reply } from "./protocol.ts";
import { type Child, createReader, type Read } from "./reader.ts";

const dir = mkdtempSync(join(tmpdir(), "reader-"));
const root = join(dir, "root");
const file = (name: string, data: string | Buffer) => {
	const path = join(root, name);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, data);
	return path;
};
const fixture = (source: string, name: string) =>
	Bun.file(
		join(
			import.meta.dirname,
			`../../../../../packages/sources/src/${source}/fixtures/${name}`,
		),
	).text();

const spawn = (script: string, mode = "") => {
	const pids: number[] = [];
	return {
		pids,
		start(): Child {
			let message: (data: unknown) => void = () => {};
			let exit = () => {};
			const child = Bun.spawn(
				[process.execPath, join(import.meta.dirname, "testing", script), mode],
				{
					ipc: (data) => message(data),
					onExit: () => exit(),
					stdout: "ignore",
					stderr: "ignore",
				},
			);
			pids.push(child.pid);
			return {
				send: (job) => child.send(job),
				listen(onMessage, onExit) {
					message = onMessage;
					exit = onExit;
				},
				kill: () => child.kill(9),
				memory: () => {
					const ps = Bun.spawnSync(["ps", "-o", "rss=", "-p", `${child.pid}`]);
					return Number(ps.stdout.toString()) * 1024;
				},
			};
		},
	};
};

const real = spawn("child.ts");
const reader = createReader({ spawn: real.start });
beforeAll(() => mkdirSync(root, { recursive: true }));
afterAll(() => {
	reader.close();
	rmSync(dir, { recursive: true, force: true });
});

const read = (path: string, source: Job["source"] = "claude_code") =>
	reader.read({ source, root, path });
const records = (result: Read) =>
	"events" in result
		? result.events.flatMap((e) => (e.type === "record" ? [e.record] : []))
		: [];
const session = () => fixture("claude_code", "session.jsonl");

test("reads each live source, compressed or not", async () => {
	const claude = file("s.jsonl", await session());
	expect(records(await read(claude))).toHaveLength(1);
	const rollout = await fixture("codex", "rollout.jsonl");
	const packed = file("rollout-a.jsonl.zst", zstdCompressSync(rollout));
	expect(records(await read(packed, "codex"))).toHaveLength(1);
	const transcript = await fixture("pocket", "transcript.json");
	file("20260301090000/transcript.json", transcript);
	file("20260301090000/notes.md", "Buy a lid.");
	const meeting = await read(join(root, "20260301090000"), "pocket");
	expect(records(meeting)).toHaveLength(1);
	expect("events" in meeting && meeting.events.map((e) => e.type)).toContain(
		"note",
	);
});

test("opens nothing outside the source's folder, and no pipe or device", async () => {
	const outside = join(dir, "outside.jsonl");
	writeFileSync(outside, await session());
	symlinkSync(outside, join(root, "out.jsonl"));
	symlinkSync("/dev/zero", join(root, "device.jsonl"));
	Bun.spawnSync(["mkfifo", join(root, "pipe.jsonl")]);
	mkdirSync(join(root, "linked"));
	symlinkSync(outside, join(root, "linked/transcript.json"));
	const refused = [
		await read(join(root, "out.jsonl")),
		await read(join(root, "device.jsonl")),
		await read(join(root, "pipe.jsonl")),
		await read(join(root, "linked"), "pocket"),
		await read(outside),
	];
	for (const result of refused) expect(result).toHaveProperty("error");
	expect(JSON.stringify(refused)).not.toContain(dir);
});

// The ZIP reader opens by path, so only the check before it stops a pipe.
test("a pipe posing as an export is not waited on", async () => {
	Bun.spawnSync(["mkfifo", join(root, "pipe.zip")]);
	const result = await read(join(root, "pipe.zip"), "export");
	expect(result).toEqual({ error: "That is not a file." });
});

test("an error that names a path is not passed on", async () => {
	const result = await read(join(root, "gone.jsonl"));
	expect(result).toEqual({ error: "The file could not be read." });
});

test("a link that stays inside is read", async () => {
	const target = file("kept/s.jsonl", await session());
	symlinkSync(target, join(root, "alias.jsonl"));
	expect(records(await read(join(root, "alias.jsonl")))).toHaveLength(1);
});

test("a file over the size cap is not read", () => {
	const path = file("long.jsonl", "x".repeat(2000));
	expect(() => readInside(root, path, 1000)).toThrow("too large");
});

test("decompression stops at the cap", async () => {
	const bomb = zstdCompressSync(Buffer.alloc(50_000_000));
	await expect(unzstd(bomb, 1_000_000)).rejects.toThrow("too large");
});

// About 90 MB of `{}` in an 0.5 MB ZIP: freezes and then kills a naive parser.
const bomb = (count: number) => {
	// Random runs keep it under the ZIP reader's own compression-ratio guard.
	const noise = Array.from({ length: count / 1000 }, () =>
		JSON.stringify(crypto.getRandomValues(new Uint8Array(48)).join("")),
	);
	const body = noise.map((n) => `${n},${"{},".repeat(999)}{}`).join(",");
	// A real chat first, so that the parser is the one that meets the rest.
	const data = `[{"mapping":{}},${body}]`;
	return buildZip([{ name: "conversations.json", data }]);
};

test("a ZIP that expands to millions of objects fails cleanly", async () => {
	const result = await read(file("bomb.zip", bomb(30_000_000)), "export");
	expect(JSON.stringify(result)).toMatch(/"failed"|"error"/);
	expect(records(result)).toEqual([]);
	expect(records(await read(file("s.jsonl", await session())))).toHaveLength(1);
}, 60_000);

test("a parse that outgrows its memory limit is stopped", async () => {
	const small = createReader({ spawn: real.start, maxMemory: 250_000_000 });
	const path = file("big.zip", bomb(8_000_000));
	const result = await small.read({ source: "export", root, path });
	expect(result).toEqual({
		error: "This file needs too much memory to read.",
	});
	small.close();
}, 60_000);

test.each([
	["exit", "The reader stopped on this file."],
	["hang", "Reading this file took too long."],
	["grow", "This file needs too much memory to read."],
	["lie", "The file could not be read."],
])(
	"a reader that will %s costs one file",
	async (mode, error) => {
		const bad = spawn("bad.ts", mode);
		const broken = createReader({
			spawn: bad.start,
			timeoutMs: mode === "grow" ? 10_000 : 1000,
			maxMemory: 250_000_000,
		});
		const job = { source: "codex" as const, root, path: "x" };
		// Asked together: the second waits its turn and gets a new process.
		const both = await Promise.all([broken.read(job), broken.read(job)]);
		expect(both).toEqual([{ error }, { error }]);
		expect(bad.pids).toHaveLength(2);
		broken.close();
	},
	30_000,
);

// Another program replaces a parent folder between the check and the open.
test("a folder swapped for a link after the check opens nothing", () => {
	const elsewhere = join(dir, "elsewhere");
	mkdirSync(elsewhere);
	writeFileSync(join(elsewhere, "s.jsonl"), "not yours");
	const path = file("swapped/s.jsonl", "mine");
	const swapping: typeof openSync = (opened, flags) => {
		renameSync(join(root, "swapped"), join(root, "moved"));
		symlinkSync(elsewhere, join(root, "swapped"));
		return openSync(opened, flags);
	};
	expect(() => openInside(root, path, swapping)).toThrow("changed");
});

test("an export is read through the file that was checked", async () => {
	const chats = await fixture("chatgpt", "v1.json");
	const zip = buildZip([{ name: "conversations.json", data: chats }]);
	const result = await read(file("export.zip", zip), "export");
	expect(records(result).length).toBeGreaterThan(0);
});

test("results past the budget fail the file, however small the reader", async () => {
	const tight = createReader({ spawn: real.start, maxResult: 100 });
	const path = file("s.jsonl", await session());
	expect(await tight.read({ source: "claude_code", root, path })).toEqual({
		error: "This file holds too much to import at once.",
	});
	tight.close();
});

const silent = (kill: () => void): Child => ({
	send() {},
	listen() {},
	kill,
	memory: () => 0,
});
const job = { source: "codex" as const, root, path: "x" };

test("a reader that is already gone when stopped costs one file", async () => {
	const gone = createReader({
		spawn: () =>
			silent(() => {
				throw new Error("kill ESRCH");
			}),
		timeoutMs: 50,
	});
	expect(await gone.read(job)).toEqual({
		error: "Reading this file took too long.",
	});
});

test("closing ends the read under way and those waiting", async () => {
	let started = 0;
	const idle = createReader({
		spawn: () => {
			started++;
			return silent(() => {});
		},
		timeoutMs: 60_000,
	});
	const both = Promise.all([idle.read(job), idle.read(job)]);
	await Bun.sleep(20);
	idle.close();
	const stopped = { error: "Reading was stopped." };
	expect(await both).toEqual([stopped, stopped]);
	expect(started).toBe(1);
});

/** A reader that answers each job with whatever `replies` makes of it. */
const answering = (replies: (job: Job) => unknown) => {
	const seen = { kills: 0, polls: 0 };
	let message: (data: unknown) => void = () => {};
	const start = (): Child => ({
		send: (job) => queueMicrotask(() => message(replies(job))),
		listen(onMessage) {
			message = onMessage;
		},
		kill: () => void seen.kills++,
		memory: () => {
			seen.polls++;
			return 0;
		},
	});
	return { seen, start };
};

test("an answer to the job before is not taken for this one", async () => {
	const late = answering((sent) => ({ id: sent.id - 1, done: true }));
	const reader = createReader({ spawn: late.start });
	expect(await reader.read(job)).toEqual({
		error: "The file could not be read.",
	});
});

test("a job's timer and memory watch end with it", async () => {
	const quick = answering((sent) => ({ id: sent.id, done: true }));
	const reader = createReader({ spawn: quick.start, timeoutMs: 20, pollMs: 5 });
	expect(await reader.read(job)).toEqual({ events: [] });
	const { polls } = quick.seen;
	await Bun.sleep(60);
	expect(quick.seen).toEqual({ kills: 0, polls });
});

test("a job that cannot be sent fails alone and leaves nothing running", async () => {
	let polls = 0;
	const deaf = createReader({
		spawn: () => ({
			...silent(() => {}),
			send() {
				throw new Error("channel closed");
			},
			memory: () => ++polls && 0,
		}),
		pollMs: 5,
	});
	expect(await deaf.read(job)).toEqual({
		error: "The reader stopped on this file.",
	});
	await Bun.sleep(30);
	expect(polls).toBe(0);
});

test("a reader that could not start does not stop the next file", async () => {
	const quick = answering((sent) => ({ id: sent.id, done: true }));
	let starts = 0;
	const reader = createReader({
		spawn: () => {
			if (!starts++) throw new Error("no process");
			return quick.start();
		},
	});
	expect(await Promise.all([reader.read(job), reader.read(job)])).toEqual([
		{ error: "The reader could not start." },
		{ events: [] },
	]);
});

test("a result too long to measure is over the budget", async () => {
	const huge = answering((sent) => ({
		id: sent.id,
		event: { type: "unknown", what: "huge" },
	}));
	const reader = createReader({ spawn: huge.start });
	const { stringify } = JSON;
	// What a string past the engine's limit does, without building one.
	JSON.stringify = () => {
		throw new RangeError("Invalid string length");
	};
	try {
		expect(await reader.read(job)).toEqual({
			error: "This file holds too much to import at once.",
		});
	} finally {
		JSON.stringify = stringify;
	}
});

test("nothing of a finished read is kept for the next", async () => {
	const path = file("s.jsonl", await session());
	// Made elsewhere, so no local here holds on to the result.
	const forgotten = async () => {
		const result = await reader.read({ source: "claude_code", root, path });
		return new WeakRef(result);
	};
	const last = await forgotten();
	await Bun.sleep(10);
	Bun.gc(true);
	expect(last.deref()).toBeUndefined();
});

test("a folder that only starts like the source's is outside it", () => {
	const sibling = join(`${root}-other`, "s.jsonl");
	mkdirSync(join(sibling, ".."));
	writeFileSync(sibling, "not yours");
	expect(() => openInside(root, sibling)).toThrow("outside");
});

test("an export swapped after the check is still the one checked", async () => {
	const chats = await fixture("chatgpt", "v1.json");
	const path = file(
		"swapped.zip",
		buildZip([{ name: "conversations.json", data: chats }]),
	);
	const other = file(
		"other.zip",
		buildZip([{ name: "conversations.json", data: "[]" }]),
	);
	const sent: Reply[] = [];
	await handle(
		{ id: 1, source: "export", root, path },
		(reply) => sent.push(reply),
		(from, name) => {
			const opened = openInside(from, name);
			renameSync(other, path);
			return opened;
		},
	);
	expect(sent.some((r) => "event" in r && r.event.type === "record")).toBe(
		true,
	);
});

test.each([
	["notes.md", "a link out of the folder"],
	["meta.json", "a link out of the folder"],
	["notes.md", "a folder"],
	["meta.json", "a link to nothing"],
])("a %s that is %s does not lose the transcript", async (name, what) => {
	const folder = `${name}-${what}/20260301090000`;
	file(`${folder}/transcript.json`, await fixture("pocket", "transcript.json"));
	const bad = join(root, folder, name);
	const outside = join(dir, "private.txt");
	writeFileSync(outside, "not yours");
	if (what === "a folder") mkdirSync(bad);
	else symlinkSync(what === "a link to nothing" ? `${bad}.gone` : outside, bad);
	const result = await read(join(root, folder), "pocket");
	expect(records(result)).toHaveLength(1);
	expect("events" in result && result.events).toContainEqual({
		type: "failed",
		reason: `${name} could not be read.`,
	});
});

const zipOf = (name: string, data: string) => buildZip([{ name, data }]);
const chats = async (source: string) =>
	zipOf(
		source === "grok" ? "prod-grok-backend.json" : "conversations.json",
		await fixture(source, "v1.json"),
	);
const readParts = (...names: string[]) => {
	const [path = "", ...more] = names.map((name) => join(root, name));
	return reader.read({ source: "export", root, path, more });
};

test.each(["chatgpt", "claude", "grok"])(
	"finds that an export is %s's, and reads it",
	async (kind) => {
		file(`kind/${kind}.zip`, await chats(kind));
		const result = await readParts(`kind/${kind}.zip`);
		expect(result).toMatchObject({ kind });
		expect(records(result).length).toBeGreaterThan(0);
	},
);

test("a split export is read as one", async () => {
	file("split/1.zip", await chats("claude"));
	file(
		"split/2.zip",
		zipOf("conversations.json", await fixture("claude", "v2.json")),
	);
	file("split/3.zip", zipOf("projects.json", "[]"));
	file("split/4.zip", zipOf("memories/invented.json", "[]"));
	const alone = records(await readParts("split/1.zip"));
	const all = await readParts(
		"split/3.zip",
		"split/1.zip",
		"split/2.zip",
		"split/4.zip",
	);
	expect(all).toMatchObject({ kind: "claude" });
	expect(records(all).length).toBeGreaterThan(alone.length);
	expect(JSON.stringify(all)).toContain("skipped:unread-file:project");
	expect(JSON.stringify(all)).not.toContain("nothing that can be");
});

test("parts that only together say whose they are, are read", async () => {
	file("named/1.zip", zipOf("conversations.json", "[]"));
	file("named/2.zip", zipOf("users.json", "[]"));
	expect(await readParts("named/1.zip", "named/2.zip")).toMatchObject({
		kind: "claude",
	});
});

test("a ZIP that is no export says so, without its name", async () => {
	file("private-name.zip", zipOf("notes.txt", "private"));
	expect(await readParts("private-name.zip")).toEqual({
		error: "That is not a ChatGPT, Claude or Grok export.",
	});
});

test("every part of a split export is checked like the first", async () => {
	file("part/ok.zip", await chats("claude"));
	const outside = join(dir, "outside.zip");
	writeFileSync(outside, await chats("claude"));
	symlinkSync(outside, join(root, "part/out.zip"));
	Bun.spawnSync(["mkfifo", join(root, "part/pipe.zip")]);
	expect(await readParts("part/ok.zip", "part/out.zip")).toEqual({
		error: "The file points outside its folder.",
	});
	expect(await readParts("part/ok.zip", "part/pipe.zip")).toEqual({
		error: "That is not a file.",
	});
});

test("every part is read through the file that was checked, then closed", async () => {
	const first = file("held/1.zip", await chats("claude"));
	const second = file("held/2.zip", zipOf("projects.json", "[]"));
	const other = file("held/other.zip", zipOf("notes.txt", "x"));
	const open: number[] = [];
	const sent: Reply[] = [];
	await handle(
		{ id: 1, source: "export", root, path: first, more: [second] },
		(reply) => sent.push(reply),
		(from, name) => {
			const file = openInside(from, name);
			open.push(file);
			if (name === second) renameSync(other, second);
			return file;
		},
	);
	expect(sent.at(-1)).toEqual({ id: 1, done: true, kind: "claude" });
	expect(JSON.stringify(sent)).toContain("skipped:unread-file:project");
	expect(open).toHaveLength(2);
	for (const file of open) expect(() => fstatSync(file)).toThrow();
});

test("a file already open is closed when a later part is refused", async () => {
	const first = file("closed/1.zip", await chats("claude"));
	const open: number[] = [];
	await handle(
		{ id: 1, source: "export", root, path: first, more: [join(root, "gone")] },
		() => {},
		(from, name) => {
			const file = openInside(from, name);
			open.push(file);
			return file;
		},
	);
	expect(open).toHaveLength(1);
	expect(() => fstatSync(open[0] as number)).toThrow();
});

test("a kind main does not know is refused", async () => {
	const lying = answering((sent) => ({ id: sent.id, done: true, kind: "x" }));
	expect(await createReader({ spawn: lying.start }).read(job)).toEqual({
		error: "The file could not be read.",
	});
});

test.each(["chatgpt", "grok"])(
	"claude's and %s's ZIPs together are refused, neither dropped",
	async (other) => {
		file("mixed/1.zip", await chats("claude"));
		file("mixed/2.zip", await chats(other));
		for (const names of [
			["mixed/1.zip", "mixed/2.zip"],
			["mixed/2.zip", "mixed/1.zip"],
		])
			expect(await readParts(...names)).toEqual({
				error: "These files are from different services.",
			});
	},
);

test("a later ZIP that is no export is mentioned", async () => {
	file("stray/1.zip", await chats("claude"));
	file("stray/2.zip", zipOf("private-name.txt", "private"));
	const result = await readParts("stray/1.zip", "stray/2.zip");
	expect(result).toMatchObject({ kind: "claude" });
	expect("events" in result && result.events).toContainEqual({
		type: "failed",
		reason: "One of the ZIPs holds nothing that can be imported.",
	});
	expect(JSON.stringify(result)).not.toContain("private");
});

test.each(["{{{", '[{"chat_messages":['])(
	"a damaged part (%s) is reported and the good one read",
	async (damaged) => {
		file("damaged/1.zip", zipOf("conversations.json", damaged));
		file("damaged/2.zip", await chats("claude"));
		const result = await readParts("damaged/1.zip", "damaged/2.zip");
		expect(records(result).length).toBeGreaterThan(0);
		expect("events" in result && result.events).toContainEqual({
			type: "failed",
			reason: "not valid JSON",
		});
		expect(JSON.stringify(result)).not.toContain("nothing that can be");
	},
);

test.each([
	["an export without a kind", "export" as const, {}],
	["another file with one", "codex" as const, { kind: "claude" }],
	["a field main does not know", "codex" as const, { more: 1 }],
])("a reply for %s is refused", async (_, source, extra) => {
	const lying = answering((sent) => ({ id: sent.id, done: true, ...extra }));
	const reader = createReader({ spawn: lying.start });
	expect(await reader.read({ ...job, source })).toEqual({
		error: "The file could not be read.",
	});
});

// A file's name alone must not set one part against another.
test.each([
	["claude", "conversations-001.json", "[]"],
	["claude", "conversations-001.json", "{{{"],
	["chatgpt", "memories.json", "[]"],
])(
	"a %s part beside one holding only %s (%s) is one export",
	async (kind, name, data) => {
		file("beside/1.zip", await chats(kind));
		file("beside/2.zip", zipOf(name, data));
		const result = await readParts("beside/1.zip", "beside/2.zip");
		expect(result).toMatchObject({ kind });
		expect(records(result).length).toBeGreaterThan(0);
	},
);

test("a lone damaged export is called damaged", async () => {
	file("lone.zip", zipOf("conversations.json", "{{{"));
	expect(await readParts("lone.zip")).toEqual({
		error: "The conversations file in that export is damaged.",
	});
});

const grokBeside = "These files are from different services.";

test("Grok beside a damaged ChatGPT part is refused, not read as Grok", async () => {
	file("grokbeside/1.zip", await chats("grok"));
	file(
		"grokbeside/2.zip",
		buildZip([
			{ name: "conversations-001.json", data: "{{{" },
			{ name: "user.json", data: "{}" },
		]),
	);
	expect(await readParts("grokbeside/1.zip", "grokbeside/2.zip")).toEqual({
		error: grokBeside,
	});
});

test("Grok beside a ChatGPT part with a very long first title is refused", async () => {
	const long = JSON.stringify([{ title: "x".repeat(1_100_000), mapping: {} }]);
	file("longtitle/1.zip", await chats("grok"));
	file("longtitle/2.zip", zipOf("conversations.json", long));
	expect(await readParts("longtitle/1.zip", "longtitle/2.zip")).toEqual({
		error: grokBeside,
	});
});

test("one ZIP holding Claude chats and the Grok file is refused", async () => {
	file(
		"both.zip",
		buildZip([
			{
				name: "conversations.json",
				data: await fixture("claude", "v1.json"),
			},
			{ name: "prod-grok-backend.json", data: "{}" },
		]),
	);
	expect(await readParts("both.zip")).toEqual({ error: grokBeside });
});

const said = (day: number, words: string) =>
	JSON.stringify([
		{
			uuid: "c",
			created_at: "2026-03-01T09:00:00Z",
			chat_messages: [
				{
					uuid: "m",
					sender: "human",
					created_at: `2026-03-0${day}T09:00:00Z`,
					content: [{ type: "text", text: words }],
				},
			],
		},
	]);
const spoken = (result: Read) =>
	records(result).map((record) => record.parts[0]?.text);

test("ZIPs are read oldest first by what was said, not by any name", async () => {
	file("aged/a.zip", zipOf("conversations-000.json", said(5, "newer")));
	file("aged/b.zip", zipOf("conversations-001.json", said(2, "older")));
	for (const names of [
		["aged/a.zip", "aged/b.zip"],
		["aged/b.zip", "aged/a.zip"],
	])
		expect(spoken(await readParts(...names))).toEqual(["older", "newer"]);
});

test("ZIPs of the same age keep the order given", async () => {
	file("tied/a.zip", zipOf("conversations-001.json", said(2, "first")));
	file("tied/b.zip", zipOf("conversations-000.json", said(2, "second")));
	expect(spoken(await readParts("tied/a.zip", "tied/b.zip"))).toEqual([
		"first",
		"second",
	]);
});

test("a file that is no ZIP says so and holds back no other", async () => {
	file("junk/1.zip", "not a zip");
	file("junk/2.zip", await chats("claude"));
	const result = await readParts("junk/1.zip", "junk/2.zip");
	expect(records(result).length).toBeGreaterThan(0);
	expect("events" in result && result.events).toContainEqual({
		type: "failed",
		reason: "ZIP end record is missing",
	});
});
