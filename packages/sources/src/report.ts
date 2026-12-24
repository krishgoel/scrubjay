/**
 * Runs the live-source parsers over this machine's own files and prints counts
 * only: `bun packages/sources/src/report.ts`. Never prints anything from a file.
 */
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type { SourceEvent } from "@scrubjay/core";
import { claudeCode } from "./claude_code/index.ts";
import { codex } from "./codex/index.ts";
import { pocket } from "./pocket/index.ts";

const home = homedir();
function list(dir: string, recursive = true): string[] {
	try {
		return readdirSync(dir, { recursive, encoding: "utf8" });
	} catch (error) {
		// The error quotes the path, so it is not printed.
		if ((error as { code?: string }).code !== "ENOENT")
			console.log("A folder could not be listed.");
		return [];
	}
}

/** Reading a pipe would wait for ever, so only a regular file is opened. */
function read(path: string): string {
	if (!lstatSync(path).isFile()) throw new Error("not a file");
	return readFileSync(path, "utf8");
}

/** Whether something has this name, even if it cannot be looked at. */
function present(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch (error) {
		return !["ENOENT", "ENOTDIR"].includes(
			(error as { code?: string }).code ?? "",
		);
	}
}
const optional = (path: string) => (present(path) ? read(path) : undefined);

function count(name: string, files: number, events: Iterable<SourceEvent>) {
	const totals: Record<string, number> = { files };
	const add = (key: string, by = 1) => {
		totals[key] = (totals[key] ?? 0) + by;
	};
	const ids = new Set<string>();
	for (const event of events) {
		// `skipped:` reasons are ours; any other name came from a file.
		if (event.type === "unknown")
			add(
				event.what.startsWith("skipped:") ? event.what : "unrecognised types",
			);
		else if (event.type === "failed") add(`failed: ${event.reason}`);
		else if (event.type === "note") add("notes");
		else {
			add(ids.has(event.record.externalId) ? "repeated record ids" : "records");
			ids.add(event.record.externalId);
			if (!event.record.parts.length) add("records with no parts");
			for (const part of event.record.parts) {
				add(`${part.role} parts`);
				add("characters", part.text.length);
				if (part.text.includes("[removed]")) add("parts saying [removed]");
				if (part.text.startsWith("<")) add("parts starting with <");
			}
		}
	}
	console.log(name, totals);
}

function* sessions(
	source: typeof claudeCode | typeof codex,
	paths: string[],
): Iterable<SourceEvent> {
	for (const path of paths) {
		try {
			const bytes = readFileSync(path);
			const text = path.endsWith(".zst")
				? zstdDecompressSync(bytes, { maxOutputLength: 200_000_000 })
				: bytes;
			yield* source.parse(text.toString("utf8"));
		} catch {
			// The error can quote the path, so only the fact is counted.
			yield { type: "failed", reason: "A file could not be read." };
		}
	}
}

// A link or a folder with a session's name is not opened. A file that cannot
// be looked at is kept, so that reading it fails and is counted.
function isFile(path: string): boolean {
	try {
		return lstatSync(path).isFile();
	} catch {
		return true;
	}
}

const projects = join(home, ".claude/projects");
const all = list(projects).filter((p) => p.endsWith(".jsonl"));
// Only `<project>/<session>.jsonl`; deeper files are subagents' own.
const claude = all
	.filter((p) => p.split("/").length === 2)
	.map((p) => join(projects, p))
	.filter(isFile);
count("claude_code", claude.length, sessions(claudeCode, claude));
console.log("subagent files left out", all.length - claude.length);

const rollouts = join(home, ".codex/sessions");
const codexFiles = list(rollouts)
	.filter((p) => codex.detect([p.split("/").at(-1) ?? ""]))
	.map((p) => join(rollouts, p))
	.filter(isFile);
count("codex", codexFiles.length, sessions(codex, codexFiles));

function* meetings(root: string, folders: string[]): Iterable<SourceEvent> {
	for (const folder of folders) {
		const at = (name: string) => join(root, folder, name);
		try {
			const notes = optional(at("notes.md"));
			const meta = optional(at("meta.json"));
			yield* pocket.parse({
				folder,
				transcript: read(at("transcript.json")),
				...(meta !== undefined && { meta }),
				...(notes !== undefined && {
					notes: {
						text: notes,
						modifiedAt: statSync(at("notes.md")).mtime.toISOString(),
					},
				}),
			});
		} catch {
			yield { type: "failed", reason: "A recording could not be read." };
		}
	}
}

// Pass the recorder's `Recordings` folder, which depends on the app.
const recordings = process.argv[2];
if (recordings) {
	const folders = list(recordings, false).filter((folder) =>
		present(join(recordings, folder, "transcript.json")),
	);
	count("pocket", folders.length, meetings(recordings, folders));
}
