import type { SourceEvent } from "@scrubjay/core";
import { failed } from "./events.ts";
import { parseJson, type ZipEntry } from "./zip.ts";

/**
 * The JSON of each entry whose name matches, in name order. A file that cannot
 * be read is reported and the others carry on.
 */
export function* jsonFiles(
	entries: ZipEntry[],
	name: RegExp,
): Generator<{ json: unknown } | { event: SourceEvent }> {
	for (const { skipped } of entries)
		if (skipped) yield { event: failed(`ZIP entry skipped: ${skipped}`) };
	const matches = entries
		.filter((entry) => name.test(entry.name))
		.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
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
