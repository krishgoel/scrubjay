/**
 * A dry run over one export. Prints counts only, never content, and saves
 * nothing: `bun packages/sources/src/chatgpt/report.ts <export.zip>`
 */
import type { SourceEvent } from "@scrubjay/core";
import { listZip } from "../zip.ts";
import { chatgpt } from "./index.ts";

/** Ours, not taken from the file. Always shown, so that a zero can be seen. */
const BROKEN = "broken-branch:all-imported";
const counts = new Map([
	["chats", 0],
	["messages", 0],
	[BROKEN, 0],
]);
const count = (key: string, by = 1) =>
	counts.set(key, (counts.get(key) ?? 0) + by);
const named = (what: string) =>
	what === BROKEN ||
	what === "text-differs-from-parts" ||
	what.startsWith("skipped:");

try {
	const entries = listZip(process.argv[2] ?? "");
	for (const event of chatgpt.parse(entries) as Iterable<SourceEvent>) {
		if (event.type === "record") {
			count("chats");
			count("messages", event.record.parts.length);
		} else if (event.type === "unknown")
			// Any other name is a type the file chose.
			count(named(event.what) ? event.what : "unrecognised types");
		else if (event.type === "failed") count(`failed: ${event.reason}`);
	}
	for (const [key, value] of counts) console.log(`${value}\t${key}`);
} catch {
	// An error can quote the path, so only the fact is printed.
	console.log("That file could not be read as an export ZIP.");
	process.exitCode = 1;
}
