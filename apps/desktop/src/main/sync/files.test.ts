import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { list, roots, type Watched } from "./files.ts";

const dir = mkdtempSync(join(tmpdir(), "files-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let made = 0;

/** An empty home, and what writes and lists in it. */
function setup() {
	const home = join(dir, `home-${++made}`);
	const at = roots(home);
	const put = (path: string, text = "x") => {
		mkdirSync(join(home, path, ".."), { recursive: true });
		writeFileSync(join(home, path), text);
	};
	const listed = (kind: Watched) => list(kind, at[kind]);
	const paths = async (kind: Watched) =>
		(await listed(kind)).items.map((i) => i.path.slice(home.length + 1));
	const stamp = async (kind: Watched) =>
		(await listed(kind)).items[0]?.stamp as string;
	return { home, at, put, listed, paths, stamp };
}

const CLAUDE = ".claude/projects";
const CODEX = ".codex/sessions";
const ARCHIVED = ".codex/archived_sessions";
const POCKET = "Library/Application Support/pkt01/Recordings";

test("looks where each app writes, and nowhere else", () => {
	expect(roots("/h")).toEqual({
		claude_code: [`/h/${CLAUDE}`],
		codex: [`/h/${CODEX}`, `/h/${ARCHIVED}`],
		pocket: [`/h/${POCKET}`],
	});
});

test("lists each source's own files, archived sessions too", async () => {
	const { at, put, paths, listed } = setup();
	put(`${CLAUDE}/proj/s.jsonl`);
	put(`${CLAUDE}/proj/s/subagents/a.jsonl`);
	put(`${CODEX}/2026/03/rollout-a.jsonl.zst`);
	put(`${CODEX}/2026/03/history.jsonl`);
	put(`${ARCHIVED}/rollout-b.jsonl`);
	put(".codex/rollout-c.jsonl");
	put(`${POCKET}/20260301090000/transcript.json`);
	expect(await paths("claude_code")).toEqual([`${CLAUDE}/proj/s.jsonl`]);
	expect((await paths("codex")).sort()).toEqual([
		`${ARCHIVED}/rollout-b.jsonl`,
		`${CODEX}/2026/03/rollout-a.jsonl.zst`,
	]);
	expect((await listed("codex")).items.map((i) => i.root).sort()).toEqual(
		[...at.codex].sort(),
	);
	expect(await paths("pocket")).toEqual([`${POCKET}/20260301090000`]);
});

test("the newest comes first, whichever folder holds it", async () => {
	const { home, put, paths } = setup();
	const files = [`${ARCHIVED}/rollout-b.jsonl`, `${CODEX}/rollout-a.jsonl`];
	files.push(`${CODEX}/rollout-c.jsonl`);
	files.forEach((file, i) => {
		put(file);
		utimesSync(join(home, file), 1000 - i, 1000 - i);
	});
	expect(await paths("codex")).toEqual(files);
});

test("a stamp holds size and both times, of every file of a recording", async () => {
	const { home, put, stamp } = setup();
	const folder = `${POCKET}/20260301090000`;
	const of = (name: string) => {
		const i = statSync(join(home, folder, name));
		return `${i.size}:${i.mtimeMs}:${i.ctimeMs}`;
	};
	put(`${folder}/transcript.json`, "four");
	expect(await stamp("pocket")).toBe(`${of("transcript.json")} - -`);
	put(`${folder}/meta.json`);
	put(`${folder}/notes.md`, "two");
	expect(await stamp("pocket")).toBe(
		["transcript.json", "meta.json", "notes.md"].map(of).join(" "),
	);
});

test("new words of the same length and time change the stamp", async () => {
	const { home, put, stamp } = setup();
	const file = `${CLAUDE}/p/s.jsonl`;
	const set = (path: string, text: string) => {
		put(path, text);
		utimesSync(join(home, path), 1000, 1000);
	};
	set(file, "aaaa");
	const first = await stamp("claude_code");
	await Bun.sleep(5);
	set(file, "bbbb");
	const second = await stamp("claude_code");
	expect(second).not.toBe(first);
	await Bun.sleep(5);
	set("new", "cccc");
	renameSync(join(home, "new"), join(home, file));
	expect(await stamp("claude_code")).not.toBe(second);
});

test("folders and pipes named like sessions are not listed", async () => {
	const { home, put, paths } = setup();
	put(`${CLAUDE}/p/folder.jsonl/x`);
	execFileSync("mkfifo", [join(home, CLAUDE, "p/pipe.jsonl")]);
	put(`${CODEX}/rollout-folder.jsonl/x`);
	execFileSync("mkfifo", [join(home, CODEX, "rollout-pipe.jsonl")]);
	expect(await paths("claude_code")).toEqual([]);
	expect(await paths("codex")).toEqual([]);
});

test("a linked folder is not entered, and is counted", async () => {
	const { home, put, listed } = setup();
	put("elsewhere/s.jsonl");
	put("elsewhere/rollout-a.jsonl");
	put("elsewhere/transcript.json");
	const elsewhere = join(home, "elsewhere");
	for (const [root, name] of [
		[CLAUDE, "linked"],
		[CODEX, "2025"],
		[POCKET, "20260301090000"],
	] as const) {
		mkdirSync(join(home, root), { recursive: true });
		symlinkSync(elsewhere, join(home, root, name));
	}
	for (const kind of ["claude_code", "codex", "pocket"] as const)
		expect(await listed(kind)).toEqual({ items: [], unreadable: 1 });
});

// A recording that cannot be looked into is not an empty one.
test("what cannot be opened is counted, and what is absent is not", async () => {
	const { home, put, listed } = setup();
	expect(await listed("codex")).toEqual({ items: [], unreadable: 0 });
	put(`${CLAUDE}/proj/s.jsonl`);
	put(`${POCKET}/20260301090000/transcript.json`);
	for (const [kind, folder] of [
		["claude_code", `${CLAUDE}/proj`],
		["pocket", `${POCKET}/20260301090000`],
	] as const) {
		chmodSync(join(home, folder), 0o000);
		expect(await listed(kind)).toEqual({ items: [], unreadable: 1 });
		chmodSync(join(home, folder), 0o700);
	}
});

test("a linked file is listed, not counted as a folder", async () => {
	const { home, put, listed } = setup();
	put("elsewhere/s.jsonl");
	mkdirSync(join(home, CLAUDE, "p"), { recursive: true });
	symlinkSync(join(home, "elsewhere/s.jsonl"), join(home, CLAUDE, "p/s.jsonl"));
	mkdirSync(join(home, CODEX), { recursive: true });
	symlinkSync(
		join(home, "elsewhere/s.jsonl"),
		join(home, CODEX, "rollout-a.jsonl"),
	);
	for (const kind of ["claude_code", "codex"] as const) {
		const { items, unreadable } = await listed(kind);
		expect([items.length, unreadable]).toEqual([1, 0]);
	}
});

test("a source folder that is a link is counted, under a linked home or not", async () => {
	const { home, put } = setup();
	put("elsewhere/rollout-a.jsonl");
	put(`${ARCHIVED}/rollout-b.jsonl`);
	symlinkSync(join(home, "elsewhere"), join(home, CODEX));
	symlinkSync(home, `${home}-link`);
	for (const from of [home, `${home}-link`]) {
		const { items, unreadable } = await list("codex", roots(from).codex);
		expect([items.length, unreadable]).toEqual([1, 1]);
	}
});

test("a link that cannot be followed is counted, a missing target is not", async () => {
	const { home, put, listed } = setup();
	put("closed/inside/x");
	mkdirSync(join(home, CLAUDE), { recursive: true });
	symlinkSync(join(home, "nowhere"), join(home, CLAUDE, "gone"));
	expect(await listed("claude_code")).toEqual({ items: [], unreadable: 0 });
	symlinkSync(join(home, "closed/inside"), join(home, CLAUDE, "shut"));
	chmodSync(join(home, "closed"), 0o000);
	expect(await listed("claude_code")).toEqual({ items: [], unreadable: 1 });
	chmodSync(join(home, "closed"), 0o700);
});

test("a blocked session link is counted once", async () => {
	const { home, put, listed } = setup();
	put("closed/inside/rollout-a.jsonl");
	mkdirSync(join(home, CODEX), { recursive: true });
	symlinkSync(
		join(home, "closed/inside/rollout-a.jsonl"),
		join(home, CODEX, "rollout-a.jsonl"),
	);
	chmodSync(join(home, "closed"), 0o000);
	expect(await listed("codex")).toEqual({ items: [], unreadable: 1 });
	chmodSync(join(home, "closed"), 0o700);
});
