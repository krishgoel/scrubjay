import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { list, roots } from "./files.ts";

const dir = mkdtempSync(join(tmpdir(), "files-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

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
	// A recording that cannot be looked into is not an empty one.
	const recording = join(at.pocket, "20260301090000");
	chmodSync(recording, 0o000);
	expect(await list("pocket", at.pocket)).toEqual({
		items: [],
		unreadable: 1,
	});
	chmodSync(recording, 0o700);
	expect(await list("codex", join(home, "none"))).toEqual({
		items: [],
		unreadable: 0,
	});
});
