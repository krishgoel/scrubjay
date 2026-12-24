// Counts only, never content: bun packages/sources/src/littlebird/report.ts <file>
// For a closed copy: `immutable` ignores a write-ahead log, so rows Littlebird
// has not checkpointed yet would be missed.
import { constants, Database } from "bun:sqlite";
import { pathToFileURL } from "node:url";
import type { SourceEvent } from "@scrubjay/core";
import { littlebird } from "./index.ts";

const path = process.argv[2];
if (!path) throw new Error("usage: report.ts <path to littlebird.sqlite>");
const database = new Database(
	`${pathToFileURL(path)}?mode=ro&immutable=1`,
	constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI,
);
const counts = new Map<string, number>();
const count = (key: string, by = 1) =>
	counts.set(key, (counts.get(key) ?? 0) + by);
const table = (name: string) => {
	const rows = database.query(`SELECT data FROM ${name}`).all();
	count(`rows: ${name}`, rows.length);
	return rows as { data: string }[];
};

const events = littlebird.parse({
	projects: table("projects"),
	meetings: table("meetings"),
	journals: table("journals"),
	threads: table("threads"),
	messages: table("messages"),
}) as Iterable<SourceEvent>;
for (const event of events) {
	if (event.type === "record") {
		const { kind, origin, parts } = event.record;
		count(`records: ${kind}, ${origin}`);
		count(`parts: ${kind}, ${origin}`, parts.length);
		if (!parts.length) count(`records without parts: ${kind}`);
	} else if (event.type === "note") count(`notes: ${event.note.kind}`);
	else if (event.type === "unknown") count(`unknown: ${event.what}`);
	else count(`failed: ${event.reason}`);
}
for (const [key, value] of [...counts].sort()) console.log(`${value}\t${key}`);
