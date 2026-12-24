/**
 * The files of each watched source, newest first. A stamp changes when a file
 * does. A linked folder is not entered; what a linked file points at is checked
 * by the reader.
 */
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Job } from "./protocol.ts";

export type Watched = Exclude<Job["source"], "chatgpt">;
export const WATCHED: Watched[] = ["claude_code", "codex", "pocket"];

export const roots = (home: string): Record<Watched, string> => ({
	claude_code: join(home, ".claude/projects"),
	codex: join(home, ".codex/sessions"),
	pocket: join(home, "Library/Application Support/pkt01/Recordings"),
});

export interface Item {
	path: string;
	stamp: string;
	modified: number;
}
export interface Listing {
	items: Item[];
	/** Folders that could not be looked in, wholly or partly. */
	unreadable: number;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

export async function list(kind: Watched, root: string): Promise<Listing> {
	const items: Item[] = [];
	const unreadable = new Set<string>();

	async function entries(dir: string): Promise<Dirent[]> {
		try {
			return await readdir(dir, { withFileTypes: true });
		} catch (error) {
			// Not there: the app that writes it is not installed.
			if (code(error) !== "ENOENT") unreadable.add(dir);
			return [];
		}
	}
	async function look(path: string) {
		try {
			const info = await stat(path);
			return info.isFile() ? info : undefined;
		} catch (error) {
			if (code(error) !== "ENOENT") unreadable.add(dirname(path));
			return undefined;
		}
	}
	async function add(path: string, ...also: string[]) {
		const infos = await Promise.all([path, ...also].map(look));
		if (!infos[0]) return;
		items.push({
			path: also.length ? join(path, "..") : path,
			stamp: infos.map((i) => (i ? `${i.size}:${i.mtimeMs}` : "-")).join(" "),
			modified: Math.max(...infos.map((i) => i?.mtimeMs ?? 0)),
		});
	}
	async function walk(dir: string) {
		for (const entry of await entries(dir)) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) await walk(path);
			else if (/^rollout-.*\.jsonl(\.zst)?$/.test(entry.name)) await add(path);
		}
	}

	if (kind === "codex") await walk(root);
	else
		for (const folder of await entries(root)) {
			if (!folder.isDirectory()) continue;
			const at = (name: string) => join(root, folder.name, name);
			if (kind === "pocket")
				await add(at("transcript.json"), at("meta.json"), at("notes.md"));
			// Deeper files are subagents' own.
			else
				for (const file of await entries(join(root, folder.name)))
					if (file.name.endsWith(".jsonl")) await add(at(file.name));
		}

	items.sort((a, b) => b.modified - a.modified);
	return { items, unreadable: unreadable.size };
}
