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
import { exportKind } from "./detect.ts";
import { grok } from "./grok/index.ts";
import { listZip } from "./zip.ts";

const SOURCES = { chatgpt, claude, grok };
/** Type names the parsers made up themselves; any other came from the file. */
const OURS =
	/^(skipped:|broken-branch:|branches:|text-differs-|block:unreadable$|part:unreadable$)/;
/** An id a parser made because the file's was missing or unusable. */
const MADE = /^(sha256|chat):/;

/** The ids seen in one export, and how often each was seen. */
type Ids = Map<string, number>;
const see = (ids: Ids, id: string) => ids.set(id, (ids.get(id) ?? 0) + 1);
const repeated = (ids: Ids) => [...ids.values()].filter((n) => n > 1).length;

const entriesOf = (path: string) =>
	statSync(path).isDirectory()
		? readdirSync(path)
				.filter((name) => name.endsWith(".zip"))
				.sort()
				.flatMap((name) => listZip(join(path, name)))
		: listZip(path);

function read(path: string) {
	const entries = entriesOf(path);
	const kind = exportKind(entries);
	if (!kind) return undefined;
	const counts = new Map<string, number>(
		kind === "chatgpt" ? [["broken-branch:all-imported", 0]] : [],
	);
	const count = (key: string, by = 1) =>
		counts.set(key, (counts.get(key) ?? 0) + by);
	const chats: Ids = new Map();
	const messages: Ids = new Map();
	const dates: string[] = [];
	const date = (time: string) => {
		const day = new Date(time).toISOString().slice(0, 10);
		dates[0] = dates[0] && dates[0] < day ? dates[0] : day;
		dates[1] = dates[1] && dates[1] > day ? dates[1] : day;
	};
	count("chats with no text", 0);
	count("chats with no message times", 0);
	count("message ids made up", 0);

	for (const event of SOURCES[kind].parse(entries) as Iterable<SourceEvent>) {
		if (event.type === "failed") count(`failed: ${event.reason}`);
		else if (event.type === "unknown") {
			count(OURS.test(event.what) ? event.what : "unrecognised types");
			if (event.what === "skipped:thread-without-messages")
				count("chats with no text");
		} else if (event.type === "record") {
			const { record } = event;
			count(`chats: ${record.kind}`);
			see(chats, record.externalId);
			date(record.startedAt);
			if (record.endedAt) date(record.endedAt);
			if (record.parts.every((part) => !part.text.trim()))
				count("chats with no text");
			if (record.parts.every((part) => !part.saidAt))
				count("chats with no message times");
			for (const part of record.parts) {
				count(`message parts: ${part.role}`);
				see(messages, part.externalId);
				if (MADE.test(part.externalId)) count("message ids made up");
				if (part.saidAt) date(part.saidAt);
			}
		}
	}
	count("chat ids that repeat", repeated(chats));
	count("message ids that repeat", repeated(messages));

	const lines = [`export: ${kind}`];
	for (const [key, value] of [...counts].sort()) lines.push(`${value}\t${key}`);
	lines.push(`earliest: ${dates[0] ?? "none"}`);
	lines.push(`latest: ${dates[1] ?? "none"}`);
	return { lines, chats, messages };
}

function main(paths: string[]) {
	if (!paths.length || paths.length > 2)
		return ["usage: dry-run.ts <export> [<second export>]"];
	const read1 = read(paths[0] as string);
	const read2 = paths[1] ? read(paths[1]) : undefined;
	if (!read1 || (paths[1] && !read2))
		return ["That is not a ChatGPT, Claude or Grok export."];
	const lines = [...read1.lines];
	if (read2) {
		const shared = (a: Ids, b: Ids, what: string) =>
			`${[...a.keys()].filter((id) => b.has(id)).length}\t${what}, of ${a.size} and ${b.size}`;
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
