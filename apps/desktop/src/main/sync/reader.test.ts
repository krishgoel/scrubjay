import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { buildZip } from "../../../../../packages/sources/src/testing/zip.ts";
import { readInside, unzstd } from "./open.ts";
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

const read = (
	path: string,
	source: "claude_code" | "codex" | "pocket" | "chatgpt" = "claude_code",
) => reader.read({ source, root, path });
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
	const result = await read(join(root, "pipe.zip"), "chatgpt");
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
	return buildZip([{ name: "conversations.json", data: `[${body}]` }]);
};

test("a ZIP that expands to millions of objects fails cleanly", async () => {
	const result = await read(file("bomb.zip", bomb(30_000_000)), "chatgpt");
	expect(JSON.stringify(result)).toMatch(/"failed"|"error"/);
	expect(records(result)).toEqual([]);
	expect(records(await read(file("s.jsonl", await session())))).toHaveLength(1);
}, 60_000);

test("a parse that outgrows its memory limit is stopped", async () => {
	const small = createReader({ spawn: real.start, maxMemory: 250_000_000 });
	const path = file("big.zip", bomb(8_000_000));
	const result = await small.read({ source: "chatgpt", root, path });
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
