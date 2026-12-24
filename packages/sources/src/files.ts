import type { SourceEvent } from "@scrubjay/core";
import { failed, unknown } from "./events.ts";
import { parseJson, type ZipEntry } from "./zip.ts";

/** Fixed categories for files no parser reads: a name may be personal. */
const CATEGORIES: [RegExp, string][] = [
	[/project/i, "project"],
	[/memor/i, "memory"],
	[/librar/i, "library"],
	[/feedback/i, "feedback"],
	[/user|login|account|auth/i, "account"],
];

/** Reports skipped entries and every JSON file the parser will not read. */
export function* leftOut(
	entries: ZipEntry[],
	reads: RegExp,
): Generator<SourceEvent> {
	for (const { name, path, skipped } of entries) {
		if (skipped) yield failed(`ZIP entry skipped: ${skipped}`);
		else if (name.endsWith(".json") && !reads.test(name)) {
			const [, category] = CATEGORIES.find(([match]) => match.test(path)) ?? [];
			yield unknown(`skipped:unread-file:${category ?? "other"}`);
		}
	}
}

/** Reports a hole in `name-000`, `name-001` and so on. */
export function* gaps(entries: ZipEntry[]): Generator<SourceEvent> {
	const numbers = entries.flatMap((entry) => {
		const found = /-(\d+)\.json$/.exec(entry.name);
		return entry.name.startsWith("conversations-") && found
			? [Number(found[1])]
			: [];
	});
	const distinct = new Set(numbers);
	// Not `Math.max(...)`: enough files overflow the stack.
	if ([...distinct].some((number) => number >= distinct.size))
		yield failed("a numbered conversations file is missing");
}

/**
 * The JSON of each entry whose name matches, in name order. A file that cannot
 * be read is reported and the others carry on.
 */
export function* jsonFiles(
	entries: ZipEntry[],
	name: RegExp,
): Generator<{ json: unknown } | { event: SourceEvent }> {
	const matches = entries
		.filter((entry) => name.test(entry.name))
		.sort(
			(a, b) =>
				(a.part ?? 0) - (b.part ?? 0) ||
				a.name.localeCompare(b.name, "en", { numeric: true }),
		);
	if (!matches.length)
		yield { event: failed("no conversations file in this export") };
	for (const entry of matches) {
		try {
			yield { json: parseJson(entry.read()) };
		} catch (error) {
			yield { event: failed((error as Error).message) };
		}
	}
}
