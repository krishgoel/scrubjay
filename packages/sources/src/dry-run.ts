/**
 * What an export would import, as counts only. Prints no titles, text, names,
 * paths or ids, and writes nothing:
 * `bun packages/sources/src/dry-run.ts <export.zip or folder> [<second export>]`
 * A folder stands for a split export. Two exports also show the ids they share.
 * A message part is one message, but a pasted attachment is a part of its own
 * and a very long message is several.
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SourceEvent } from "@scrubjay/core";
import { chatgpt } from "./chatgpt/index.ts";
import { claude } from "./claude/index.ts";
import { kindOf } from "./detect.ts";
import { grok } from "./grok/index.ts";
import { summarize } from "./summary.ts";
import { listZip } from "./zip.ts";

const SOURCES = { chatgpt, claude, grok };
const UNZIPPED =
	"That export is already unzipped. Give the ZIP, or a folder of ZIPs.";
const EXPORTED = /^(conversations(-\d+)?|prod-grok-backend)\.json$/;

/** A problem is one fixed sentence: it never holds a path or content. */
function open(path: string) {
	if (!statSync(path).isDirectory()) {
		if (/\.json$/i.test(path)) return UNZIPPED;
		return { zips: [listZip(path)], notes: [] };
	}
	const found = readdirSync(path, { withFileTypes: true });
	if (found.some((item) => EXPORTED.test(item.name))) return UNZIPPED;
	const zips = found
		.filter((item) => !item.isDirectory() && /\.zip$/i.test(item.name))
		.map((item) => item.name);
	const notes = [`ZIP files read: ${zips.length}`];
	if (found.some((item) => item.isDirectory()))
		notes.push("folders inside were not read");
	if (!zips.length) return `That folder holds no ZIP. ${notes[1] ?? ""}`.trim();
	return { zips: zips.map((name) => listZip(join(path, name))), notes };
}

function read(path: string) {
	const opened = open(path);
	if (typeof opened === "string") return opened;
	const { zips, notes } = opened;
	const { kind, problem, notes: reported } = kindOf(zips);
	if (!kind) return problem;
	// One at a time: a large export's events are not held all at once.
	const events = (function* () {
		yield* reported;
		yield* SOURCES[kind].parse(zips.flat()) as Iterable<SourceEvent>;
	})();
	const { counts, chats, messages, from, to } = summarize(events);
	if (kind === "chatgpt" && !counts.has("broken-branch:all-imported"))
		counts.set("broken-branch:all-imported", 0);
	const lines = [`export: ${kind}`, ...notes];
	for (const [key, value] of [...counts].sort()) lines.push(`${value}\t${key}`);
	lines.push(`earliest: ${from?.slice(0, 10) ?? "none"}`);
	lines.push(`latest: ${to?.slice(0, 10) ?? "none"}`);
	const made =
		!!counts.get("chat ids made up") || !!counts.get("message ids made up");
	return { lines, chats, messages, made };
}

function main(paths: string[]) {
	if (!paths.length || paths.length > 2)
		return ["usage: dry-run.ts <export> [<second export>]"];
	const read1 = read(paths[0] as string);
	const read2 = paths[1] ? read(paths[1]) : undefined;
	if (typeof read1 === "string") return [read1];
	if (typeof read2 === "string") return [read2];
	const lines = [...read1.lines];
	if (read2) {
		const doubt =
			read1.made || read2.made ? " (some ids are made up: proves nothing)" : "";
		const shared = (
			a: Map<string, unknown>,
			b: Map<string, unknown>,
			what: string,
		) =>
			`${[...a.keys()].filter((id) => b.has(id)).length}\t${what}, of ${a.size} and ${b.size}${doubt}`;
		lines.push("", ...read2.lines, "", "shared by both exports:");
		lines.push(shared(read1.chats, read2.chats, "chat ids"));
		lines.push(shared(read1.messages, read2.messages, "message ids"));
	}
	console.log(lines.join("\n"));
	return undefined;
}

try {
	const problem = main(process.argv.slice(2));
	if (problem) {
		console.log(problem.join("\n"));
		process.exitCode = 1;
	}
} catch {
	// An error can quote a path or the file, so only the fact is printed.
	console.log("That could not be read as an export.");
	process.exitCode = 1;
}
