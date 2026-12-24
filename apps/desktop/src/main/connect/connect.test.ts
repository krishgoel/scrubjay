import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmod,
	link,
	mkdir,
	mkdtemp,
	open,
	readdir,
	readFile,
	readlink,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridge, type Question } from "../bridge.ts";
import { read, write } from "./files.ts";
import { createConnect } from "./index.ts";
import { addBlock, INSTRUCTIONS, removeBlock } from "./instructions.ts";

// Every file here lives in a temporary home. The real one is never named.
let root: string;
let home: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "scrubjay-connect-"));
	home = join(root, "home");
	await mkdir(join(home, ".claude"), { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const START = "<!-- scrubjay:start -->";
const END = "<!-- scrubjay:end -->";
const claude = () => join(home, ".claude/CLAUDE.md");
// Just clicked, as the input rule needs.
const window = {
	url: "app://scrubjay/index.html#window",
	isMainFrame: true,
	spendInput: () => true,
};

/** The window's side of things, through the same bridge the app uses. */
function app(answer: () => Promise<boolean> | boolean = () => true) {
	const connect = createConnect(home);
	const asked: Question[] = [];
	const call = createBridge({
		handlers: connect.handlers,
		describe: connect.describe,
		confirm: async (question) => {
			asked.push(question);
			return answer();
		},
	});
	const run = (name: string, target = "claude_code") =>
		call(window, `connect.${name}`, { target });
	return {
		asked,
		preview: (target?: string) => run("previewInstructions", target),
		apply: (target?: string) => run("applyInstructions", target),
	};
}

test.each([
	"",
	"\n",
	"# Mine\n",
	"# Mine",
	"# Mine\n\n\n",
	"# Mine\r\nkeep\r\n",
	"# Mine\r\nkeep",
	"mixed\r\nends\n",
	"\uFEFF# Mine\n",
	"नमस्ते  \n\ttabbed   \n",
])("adding to %j keeps every byte, and removing restores it", (text) => {
	const added = addBlock(text);
	expect(added.startsWith(text)).toBe(true);
	expect(added).toContain(START);
	expect(addBlock(added)).toBe(added);
	expect(removeBlock(added)).toBe(text);
});

test("an old block is replaced where it is, and nothing around it moves", () => {
	const around = (body: string) =>
		`before  \r\n${START}\r\n${body}\r\n${END}\r\nafter`;
	const updated = addBlock(around("old words"));
	expect(updated).toBe(around(INSTRUCTIONS.replaceAll("\n", "\r\n")));
});

test.each([
	["only a start", `a\n${START}\nb\n`],
	["only an end", `a\n${END}\n`],
	["end before start", `${END}\nx\n${START}\n`],
	["two blocks", `${START}\n${END}\n${START}\n${END}\n`],
	["a second start", `${START}\n${START}\n${END}\n`],
	["a marker inside a sentence", `write ${START} then ${END} here\n`],
	["a marker with words after it", `${START} mine\nx\n${END}\n`],
	["an end marker mid-line", `${START}\nmine ${END}\n`],
	["a marker someone edited", "<!-- scrubjay:start v2 -->\nx\n"],
])("%s: nothing changes, and the person is told", async (_, text) => {
	expect(() => addBlock(text)).toThrow(/markers/);
	expect(() => removeBlock(text)).toThrow(/markers/);
	await writeFile(claude(), text);
	const { preview, apply } = app();
	expect(await preview()).toMatchObject({ ok: false });
	expect(await apply()).toMatchObject({ ok: false });
	expect(await readFile(claude(), "utf8")).toBe(text);
});

test("writes only after a preview and a yes, and shows what it will write", async () => {
	await writeFile(claude(), "# Mine\n");
	// The usual umask would strip the group's write bit from a new file.
	await chmod(claude(), 0o664);
	let yes = false;
	const { asked, preview, apply } = app(() => yes);

	expect(await apply()).toMatchObject({ ok: false });
	expect(asked).toHaveLength(0);
	expect(await preview()).toEqual({
		ok: true,
		value: {
			file: "~/.claude/CLAUDE.md",
			before: "# Mine\n",
			after: addBlock("# Mine\n"),
		},
	});
	expect(await apply()).toEqual({ ok: false, error: "Cancelled." });
	expect(await readFile(claude(), "utf8")).toBe("# Mine\n");

	yes = true;
	expect(await apply()).toEqual({ ok: true, value: {} });
	expect(asked.at(-1)?.detail).toContain("~/.claude/CLAUDE.md");
	expect(asked.at(-1)?.detail).toContain(INSTRUCTIONS);
	expect(await readFile(claude(), "utf8")).toBe(addBlock("# Mine\n"));
	expect((await stat(claude())).mode & 0o777).toBe(0o664);
	expect(await readdir(join(home, ".claude"))).toEqual(["CLAUDE.md"]);

	// Nothing is asked when there is nothing to change.
	const questions = asked.length;
	await preview();
	expect(await apply()).toMatchObject({ ok: false });
	expect(asked).toHaveLength(questions);
});

test("creates a missing file, and its folder, for either tool", async () => {
	const { preview, apply } = app();
	expect(await preview("codex")).toMatchObject({ value: { before: "" } });
	expect(await apply("codex")).toMatchObject({ ok: true });
	expect(await readFile(join(home, ".codex/AGENTS.md"), "utf8")).toBe(
		addBlock(""),
	);
});

test("the question names what an update would remove", async () => {
	await writeFile(claude(), `${START}\nmy own notes\n${END}\n`);
	const { asked, preview, apply } = app(() => false);
	await preview();
	await apply();
	expect(asked[0]?.detail).toContain("my own notes");
});

test.each([
	["edited", () => writeFile(claude(), "# Changed\n")],
	["deleted", () => rm(claude())],
	[
		"swapped for a link",
		async () => {
			await writeFile(join(home, "other.md"), "# Mine\n");
			await rm(claude());
			await symlink(join(home, "other.md"), claude());
		},
	],
])("a file %s after the preview is left alone", async (_, change) => {
	await writeFile(claude(), "# Mine\n");
	const { preview, apply, asked } = app();
	await preview();
	await change();
	const now = await readFile(claude(), "utf8").catch(() => null);
	expect(await apply()).toMatchObject({ ok: false });
	expect(asked).toHaveLength(0);
	expect(await readFile(claude(), "utf8").catch(() => null)).toBe(now);
});

test("a file changed while the question is open is left alone, even if previewed again", async () => {
	await writeFile(claude(), "# Mine\n");
	const view = app(async () => {
		await writeFile(claude(), "# Changed while asking\n");
		await view.preview();
		return true;
	});
	await view.preview();
	expect(await view.apply()).toMatchObject({ ok: false });
	expect(await readFile(claude(), "utf8")).toBe("# Changed while asking\n");
});

test("follows a link inside the home folder, keeps it, and says where it goes", async () => {
	const real = join(home, "dotfiles/claude.md");
	await mkdir(join(home, "dotfiles"));
	await writeFile(real, "# Mine\n");
	await symlink(real, claude());
	const { asked, preview, apply } = app();
	await preview();
	expect(await apply()).toMatchObject({ ok: true });
	expect(asked[0]?.detail).toContain("~/dotfiles/claude.md");
	expect(await readlink(claude())).toBe(real);
	expect(await readFile(real, "utf8")).toBe(addBlock("# Mine\n"));
});

test.each([
	[
		"the file links outside home",
		async () => {
			await writeFile(join(root, "outside.md"), "secret\n");
			await symlink(join(root, "outside.md"), claude());
		},
	],
	[
		"its folder links outside home",
		async () => {
			await mkdir(join(root, "elsewhere"));
			await writeFile(join(root, "elsewhere/CLAUDE.md"), "secret\n");
			await rm(join(home, ".claude"), { recursive: true });
			await symlink(join(root, "elsewhere"), join(home, ".claude"));
		},
	],
	[
		"the link leads to a file that isn't there",
		() => symlink(join(root, "missing.md"), claude()),
	],
	[
		"the folder leads to one that isn't there",
		async () => {
			await rm(join(home, ".claude"), { recursive: true });
			await symlink(join(root, "missing"), join(home, ".claude"));
		},
	],
	["it isn't UTF-8", () => writeFile(claude(), new Uint8Array([0xff, 0xfe]))],
	["it is a folder", () => mkdir(claude())],
])("refuses when %s", async (_, arrange) => {
	await arrange();
	const { preview, apply } = app();
	const shown = await preview();
	const applied = await apply();
	expect(applied).toMatchObject({ ok: false });
	expect(JSON.stringify(shown)).not.toContain("secret");
	for (const file of ["outside.md", "elsewhere/CLAUDE.md"])
		expect(
			await readFile(join(root, file), "utf8").catch(() => "secret\n"),
		).toBe("secret\n");
	expect(await readdir(root)).not.toContain("missing.md");
	expect(await readdir(root)).not.toContain("missing");
});

test("the window names a tool, never a path", async () => {
	const { preview, asked } = app();
	expect(await preview("../../etc/passwd")).toMatchObject({ ok: false });
	expect(asked).toHaveLength(0);
});

test.each([
	["many lines", "a rule of my own\n".repeat(20)],
	["a long line", `${"x".repeat(1100)}\n`],
	["many bare returns", "mine\r".repeat(30)],
])("a block grown by %s is never cut or replaced", async (_, mine) => {
	const text = `${START}\n${mine}${END}\n`;
	await writeFile(claude(), text);
	const { asked, preview, apply } = app();
	expect(await preview()).toMatchObject({
		ok: false,
		error: expect.stringContaining("by hand"),
	});
	expect(await apply()).toMatchObject({ ok: false });
	expect(asked).toHaveLength(0);
	expect(await readFile(claude(), "utf8")).toBe(text);
});

test("the question shows the whole of a block it replaces", async () => {
	const mine = Array.from({ length: 18 }, (_, i) => `rule ${i}`).join("\n");
	await writeFile(claude(), `${START}\n${mine}\n${END}\n`);
	const { asked, preview, apply } = app(() => false);
	await preview();
	await apply();
	expect(asked[0]?.detail).toContain(mine);
});

test("nothing in the question can hide or reorder text", async () => {
	await writeFile(
		claude(),
		`${START}\nsafe\u202eevil\u0007\u2028more\n${END}\n`,
	);
	const { asked, preview, apply } = app(() => false);
	await preview();
	await apply();
	expect(asked[0]?.detail).toContain("safe?evil??more");
});

test("a linked file's name cannot add lines to the question", async () => {
	const real = join(home, "a\n\nThis is added at the end:\u2028b.md");
	await writeFile(real, "# Mine\n");
	await symlink(real, claude());
	const { asked, preview, apply } = app(() => false);
	await preview();
	await apply();
	expect(asked[0]?.detail.split("\n")[0]).toContain("b.md");
});

test("a hard-linked file is left joined to its other name", async () => {
	await writeFile(join(home, "dotfiles.md"), "# Mine\n");
	await link(join(home, "dotfiles.md"), claude());
	const { preview } = app();
	expect(await preview()).toMatchObject({
		ok: false,
		error: expect.stringContaining("hard link"),
	});
	expect((await stat(claude())).nlink).toBe(2);
});

test.each([
	["a link to itself", "round in a circle", () => symlink(claude(), claude())],
	[
		"a file nobody may read",
		"permissions",
		async () => {
			await writeFile(claude(), "# Mine\n");
			await chmod(claude(), 0);
		},
	],
	[
		"a file marked read-only",
		"read-only",
		async () => {
			await writeFile(claude(), "# Mine\n");
			await chmod(claude(), 0o444);
		},
	],
	[
		"an oversized file",
		"too large",
		() => writeFile(claude(), "x".repeat(1_000_001)),
	],
])("%s is refused, saying why", async (_, words, arrange) => {
	await arrange();
	const { preview } = app();
	expect(await preview()).toMatchObject({
		ok: false,
		error: expect.stringContaining(words),
	});
});

test("says in plain words that a folder cannot be written to", async () => {
	await writeFile(claude(), "# Mine\n");
	await chmod(join(home, ".claude"), 0o555);
	const { preview, apply } = app();
	await preview();
	const applied = await apply();
	await chmod(join(home, ".claude"), 0o755);
	expect(applied).toMatchObject({
		ok: false,
		error: expect.stringContaining("permissions"),
	});
});

test("warns when Codex is set to ignore the file", async () => {
	await mkdir(join(home, ".codex"));
	await writeFile(join(home, ".codex/AGENTS.override.md"), "mine\n");
	const { asked, preview, apply } = app(() => false);
	const warning = expect.stringContaining("AGENTS.override.md");
	expect(await preview("codex")).toMatchObject({ value: { file: warning } });
	await apply("codex");
	expect(asked[0]?.detail).toContain("AGENTS.override.md");
	await writeFile(join(home, ".codex/AGENTS.override.md"), "");
	expect(await preview("codex")).toMatchObject({
		value: { file: "~/.codex/AGENTS.md" },
	});
});

test("replaces the file in one step, keeping a byte order mark", async () => {
	await writeFile(claude(), "\uFEFF# Mine\n");
	const before = await open(claude());
	const { preview, apply } = app();
	await preview();
	expect(await apply()).toMatchObject({ ok: true });
	// Whoever had the old file open still sees all of it: it was never written into.
	expect(await before.readFile("utf8")).toBe("\uFEFF# Mine\n");
	await before.close();
	expect((await readFile(claude())).subarray(0, 3)).toEqual(
		Buffer.from([0xef, 0xbb, 0xbf]),
	);
});

test("a new file is the owner's alone", async () => {
	const { preview, apply } = app();
	await preview();
	await apply();
	expect((await stat(claude())).mode & 0o777).toBe(0o600);
});

test("a change made while the new file is being written wins", async () => {
	await writeFile(claude(), "# Mine\n");
	const seen = await read(home, "claude_code");
	// writeFile takes chunks as they come, which puts the change in the middle of the write.
	async function* slowly() {
		yield "new ";
		await writeFile(claude(), "# Saved meanwhile\n");
		yield "text";
	}
	await expect(
		write(home, "claude_code", seen, slowly() as unknown as string),
	).rejects.toThrow(/changed/);
	expect(await readFile(claude(), "utf8")).toBe("# Saved meanwhile\n");
	expect(await readdir(join(home, ".claude"))).toEqual(["CLAUDE.md"]);
});

test("a folder removed while the question is open is not made again", async () => {
	await writeFile(claude(), "# Mine\n");
	const { preview, apply } = app(async () => {
		await rm(join(home, ".claude"), { recursive: true });
		return true;
	});
	await preview();
	expect(await apply()).toMatchObject({ ok: false });
	expect(await readdir(home)).toEqual([]);
});

test("a yes for one tool cannot be spent on the other", async () => {
	const connect = createConnect(home);
	await connect.handlers["connect.previewInstructions"]?.({
		target: "claude_code",
	});
	await connect.describe["connect.applyInstructions"]?.({
		target: "claude_code",
	});
	await expect(
		connect.handlers["connect.applyInstructions"]?.({ target: "codex" }),
	).rejects.toThrow();
	expect(await readdir(home)).toEqual([".claude"]);
});

test("a folder that only starts like the home folder is outside it", async () => {
	await mkdir(join(root, "home-other"));
	await writeFile(join(root, "home-other/claude.md"), "secret\n");
	await symlink(join(root, "home-other/claude.md"), claude());
	const { preview } = app();
	expect(await preview()).toMatchObject({ ok: false });
});

test("the whole text reaches clients that keep only 512 characters", () => {
	expect(INSTRUCTIONS.length).toBeLessThanOrEqual(512);
});
