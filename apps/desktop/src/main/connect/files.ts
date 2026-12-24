// Reads and writes the two instruction files, and no others.
import { randomUUID } from "node:crypto";
import {
	chmod,
	lstat,
	mkdir,
	readFile,
	realpath,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { UserError } from "../bridge.ts";

export const FILES = {
	claude_code: ".claude/CLAUDE.md",
	codex: ".codex/AGENTS.md",
} as const;
export type Target = keyof typeof FILES;

// Far above any real instruction file; its whole text goes to the window.
const MAX_BYTES = 1_000_000;

/** A file as it was read. `path` is where it really is; `text` is null if there is none. */
export type Snapshot = {
	path: string;
	shown: string;
	text: string | null;
	mode: number;
};

const missing = (error: NodeJS.ErrnoException) => {
	if (error.code === "ENOENT") return null;
	throw error;
};

export async function read(home: string, target: Target): Promise<Snapshot> {
	const named = join(home, FILES[target]);
	const name = `~/${FILES[target]}`;
	const realHome = await realpath(home);
	let path = await realpath(named).catch(missing);
	if (!path) {
		const folder = await realpath(dirname(named)).catch(missing);
		path = join(
			folder ?? join(realHome, dirname(FILES[target])),
			basename(named),
		);
	}
	if (!path.startsWith(realHome + sep))
		throw new UserError(
			`${name} leads outside your home folder, so Scrubjay won't touch it.`,
		);
	const shown = `~/${relative(realHome, path)}`;
	// A link that leads nowhere is still a link here, so the check below refuses it.
	const info = await lstat(path).catch(missing);
	if (!info) return { path, shown, text: null, mode: 0o600 };
	if (!info.isFile() || info.size > MAX_BYTES)
		throw new UserError(`${name} isn't a text file Scrubjay can edit.`);
	try {
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(await readFile(path));
		return { path, shown, text, mode: info.mode & 0o7777 };
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		throw new UserError(
			`${name} isn't UTF-8 text, so Scrubjay won't touch it.`,
		);
	}
}

export async function unchanged(home: string, target: Target, seen: Snapshot) {
	const now = await read(home, target);
	if (now.path !== seen.path || now.text !== seen.text)
		throw new UserError(
			"The file changed since you looked at it. Look at the change again.",
		);
	return now;
}

/** Replaces the file in one step, only if it is still what was seen. */
export async function write(
	home: string,
	target: Target,
	seen: Snapshot,
	text: string,
) {
	const { mode } = await unchanged(home, target, seen);
	const folder = dirname(seen.path);
	await mkdir(folder).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "EEXIST") throw error;
	});
	const temporary = join(folder, `.scrubjay-${randomUUID()}`);
	try {
		await writeFile(temporary, text, { flag: "wx", mode });
		// The umask narrows the mode a file is created with.
		await chmod(temporary, mode);
		await unchanged(home, target, seen);
		await rename(temporary, seen.path);
	} finally {
		await rm(temporary, { force: true });
	}
}
