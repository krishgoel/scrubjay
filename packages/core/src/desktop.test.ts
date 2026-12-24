import { expect, test } from "bun:test";
import { z } from "zod";
import { desktopContract, desktopEvents } from "./desktop.ts";
import { sourceKind } from "./records.ts";
import { sample } from "./sample.ts";

test("nothing sent to the window has a field named like a secret", () => {
	const outputs = [
		...Object.values(desktopContract).map((entry) => entry.output),
		...Object.values(desktopEvents),
	];
	const keys = outputs.flatMap((schema) => {
		const found: string[] = [];
		JSON.stringify(z.toJSONSchema(schema), (_, value) => {
			found.push(...Object.keys(value?.properties ?? {}));
			return value;
		});
		return found;
	});
	expect(keys).toContain("signedIn");
	expect(
		keys.filter((key) => /token|secret|password|key|credential/i.test(key)),
	).toEqual([]);
});

test("sample data covers every source and memory state", () => {
	const seen = (values: string[]) => [...new Set(values)].sort();
	expect(seen(sample.records.map((r) => r.source))).toEqual(
		seen(sourceKind.options),
	);
	expect(seen(sample.memories.map((m) => m.kind))).toEqual([
		"decision",
		"fact",
		"instruction",
		"preference",
	]);
	expect(seen(sample.memories.map((m) => m.status))).toEqual([
		"active",
		"proposed",
		"replaced",
		"withdrawn",
	]);
});
