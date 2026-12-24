// Reads and writes the two instruction files, and no others.
import { randomUUID } from "node:crypto";
import {
	access,
	chmod,
	constants,
	lstat,
	mkdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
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

const PERMISSIONS =
	"can't be opened or changed. Check the permissions on it and its folder";
const REASONS: Record<string, string> = {
	ELOOP: "is a link that goes round in a circle",
	EACCES: PERMISSIONS,
	EPERM: PERMISSIONS,
	EROFS: "is on a read-only disk",
};

/** Says what is wrong with the file, where the system's code tells us. */
const explain = (target: Target) => (error: NodeJS.ErrnoException) => {
	const reason = REASONS[error.code ?? ""];
	if (!reason) throw error;
	throw new UserError(`~/${FILES[target]} ${reason}.`);
};

/** Codex reads AGENTS.override.md in place of AGENTS.md when it has anything in it. */
export async function warning(home: string, target: Target) {
	if (target !== "codex") return "";
	const override = join(home, ".codex/AGENTS.override.md");
	const info = await stat(override).catch(missing);
	return info?.size
		? " (Codex is ignoring this file: ~/.codex/AGENTS.override.md has content)"
		: "";
}

export const read = (home: string, target: Target) =>
	readTarget(home, target).catch(explain(target));

async function readTarget(home: string, target: Target): Promise<Snapshot> {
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
	const refuse = (reason: string) => {
		throw new UserError(`${name} ${reason}, so Scrubjay won't touch it.`);
	};
	if (!info.isFile()) refuse("isn't a file");
	// Asked first, so an unreadable file gets the same answer everywhere: Bun on macOS already fails at
	// realpath, Node and Linux only when something tries to read.
	await access(path, constants.R_OK);
	if (info.nlink > 1)
		refuse(
			"has another hard link, which replacing it would leave with the old text",
		);
	if (!(info.mode & 0o222)) refuse("is marked read-only");
	if (info.size > MAX_BYTES) refuse("is too large");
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
export const write = (
	home: string,
	target: Target,
	seen: Snapshot,
	text: string,
) => replace(home, target, seen, text).catch(explain(target));

async function replace(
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
		// Flushed, so a power cut after the rename cannot leave an empty file.
		await writeFile(temporary, text, { flag: "wx", mode, flush: true });
		// The umask narrows the mode a file is created with.
		await chmod(temporary, mode);
		await unchanged(home, target, seen);
		// A save landing between that check and this rename is lost. The gap is far under a millisecond, and
		// closing it takes a second link to the old file, which a crash would leave behind.
		await rename(temporary, seen.path);
	} finally {
		await rm(temporary, { force: true });
	}
}
