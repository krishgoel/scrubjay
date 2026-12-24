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
import { damaged, exportKind } from "./detect.ts";
import { grok } from "./grok/index.ts";
import { listZip } from "./zip.ts";

const SOURCES = { chatgpt, claude, grok };
/** Type names the parsers made up themselves; any other came from the file. */
const OURS =
	/^(skipped:|broken-branch:|branches:|text-differs-|block:unreadable$|part:unreadable$)/;
/** An id a parser made because the file's was missing or unusable. */
const MADE = /^(sha256|chat):/;
const UNZIPPED =
	"That export is already unzipped. Give the ZIP, or a folder of ZIPs.";
const EXPORTED = /^(conversations(-\d+)?|prod-grok-backend)\.json$/;

/** The ids seen in one export, and how often each was seen. */
type Ids = Map<string, number>;
const see = (ids: Ids, id: string) => ids.set(id, (ids.get(id) ?? 0) + 1);
const repeated = (ids: Ids) => [...ids.values()].filter((n) => n > 1).length;

/** A problem is one fixed sentence: it never holds a path or content. */
function open(path: string) {
	if (!statSync(path).isDirectory()) {
		if (/\.json$/i.test(path)) return UNZIPPED;
		return { entries: listZip(path), notes: [] };
	}
	const found = readdirSync(path, { withFileTypes: true });
	if (found.some((item) => EXPORTED.test(item.name))) return UNZIPPED;
	const zips = found
		.filter((item) => !item.isDirectory() && /\.zip$/i.test(item.name))
		.map((item) => item.name)
		.sort();
	const notes = [`ZIP files read: ${zips.length}`];
	if (found.some((item) => item.isDirectory()))
		notes.push("folders inside were not read");
	if (!zips.length) return `That folder holds no ZIP. ${notes[1] ?? ""}`.trim();
	return { entries: zips.flatMap((name) => listZip(join(path, name))), notes };
}

function read(path: string) {
	const opened = open(path);
	if (typeof opened === "string") return opened;
	const { entries, notes } = opened;
	const kind = exportKind(entries);
	if (!kind)
		return damaged(entries)
			? "The conversations file in that export is damaged."
			: "That is not a ChatGPT, Claude or Grok export.";
	const counts = new Map<string, number>(
		kind === "chatgpt" ? [["broken-branch:all-imported", 0]] : [],
	);
	const count = (key: string, by = 1) =>
		counts.set(key, (counts.get(key) ?? 0) + by);
	const chats: Ids = new Map();
	/** The chat each message id was first seen in. */
	const messages = new Map<string, string>();
	const inSeveral = new Set<string>();
	let repeatedWithin = 0;
	const dates: string[] = [];
	const date = (time: string) => {
		const day = new Date(time).toISOString().slice(0, 10);
		dates[0] = dates[0] && dates[0] < day ? dates[0] : day;
		dates[1] = dates[1] && dates[1] > day ? dates[1] : day;
	};
	count("chats with no text", 0);
	count("chats with no message times", 0);
	count("chat ids made up", 0);
	count("message ids made up", 0);

	for (const event of SOURCES[kind].parse(entries) as Iterable<SourceEvent>) {
		if (event.type === "failed") count(`failed: ${event.reason}`);
		else if (event.type === "unknown") {
			// ChatGPT says so itself: a node's key looks like any other id.
			if (event.what === "made-id:from-node") count("message ids made up");
			else count(OURS.test(event.what) ? event.what : "unrecognised types");
			if (event.what === "skipped:thread-without-messages")
				count("chats with no text");
		} else if (event.type === "record") {
			const { record } = event;
			count(`chats: ${record.kind}`);
			see(chats, record.externalId);
			if (MADE.test(record.externalId)) count("chat ids made up");
			date(record.startedAt);
			if (record.endedAt) date(record.endedAt);
			if (record.parts.every((part) => !part.text.trim()))
				count("chats with no text");
			if (record.parts.every((part) => !part.saidAt))
				count("chats with no message times");
			const here = new Set<string>();
			for (const part of record.parts) {
				count(`message parts: ${part.role}`);
				const id = part.externalId;
				if (here.has(id)) repeatedWithin++;
				here.add(id);
				const chat = messages.get(id);
				if (chat === undefined) messages.set(id, record.externalId);
				else if (chat !== record.externalId) inSeveral.add(id);
				if (MADE.test(id)) count("message ids made up");
				if (part.saidAt) date(part.saidAt);
			}
		}
	}
	count("chat ids that repeat", repeated(chats));
	count("message ids repeated within one chat (a problem)", repeatedWithin);
	count(
		"message ids found in more than one chat (not a problem)",
		inSeveral.size,
	);

	const lines = [`export: ${kind}`, ...notes];
	for (const [key, value] of [...counts].sort()) lines.push(`${value}\t${key}`);
	lines.push(`earliest: ${dates[0] ?? "none"}`);
	lines.push(`latest: ${dates[1] ?? "none"}`);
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
