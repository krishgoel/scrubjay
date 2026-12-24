// The menu must show the whole of today, however the app pages its lists.
import { expect, test } from "bun:test";
import type { Client } from "./client.ts";
import { loadToday } from "./dropdown.tsx";

const at = (day: number) => ({ started_at: `2026-03-0${day}T12:00:00Z` });

test("reads on until the lists reach past today", async () => {
	const records = [[at(6)], [at(6)], [at(5)], [at(4)]];
	const notes = [[{ day: "2026-03-07" }], [{ day: "2026-03-06" }], []];
	const client = {
		call: async (name: string, { cursor = "0" }) => {
			const i = Number(cursor);
			const pages = name === "timeline.list" ? records : notes;
			return {
				records: records[i],
				notes: notes[i],
				nextCursor: i + 1 < pages.length ? String(i + 1) : null,
			};
		},
	} as unknown as Client;
	const today = await loadToday(client, "2026-03-06");
	expect(today.records).toEqual([at(6), at(6), at(5)] as never);
	expect(today.note).toEqual({ day: "2026-03-06" } as never);
});
