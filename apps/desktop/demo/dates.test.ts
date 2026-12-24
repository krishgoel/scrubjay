import { afterAll, expect, test } from "bun:test";
import { sampleClient } from "../../../packages/ui/dev/sample-client.ts";
import { around } from "./dates.ts";

const home = process.env.TZ;
afterAll(() => {
	process.env.TZ = home ?? "UTC";
});

const localDay = (time: string | Date) =>
	new Date(time).toLocaleDateString("sv-SE");

const today = async (now: Date) => {
	const client = sampleClient("ready", 0, around(now));
	const { notes } = await client.call("notes.list", { kind: "daily" });
	const { records } = await client.call("timeline.list", {});
	return { note: notes[0], records };
};

// Each moment is a different day there than in UTC.
for (const [zone, moment] of [
	["Pacific/Auckland", "2026-12-23T20:00:00Z"],
	["America/Los_Angeles", "2026-12-24T03:00:00Z"],
] as const)
	test(`the sample day is the owner's today in ${zone}`, async () => {
		process.env.TZ = zone;
		const now = new Date(moment);
		const { note, records } = await today(now);
		expect(note?.day).toBe(localDay(now));
		const todays = records.filter(
			(r) => localDay(r.started_at) === localDay(now),
		);
		expect(todays.map((r) => r.title).sort()).toEqual([
			"Cafe supplier call",
			"Release checklist",
		]);
	});

test("records have their own times, none still to come", async () => {
	process.env.TZ = "Asia/Kolkata";
	for (const moment of ["2026-12-24T01:00:00Z", "2026-12-24T17:00:00Z"]) {
		const { records } = await today(new Date(moment));
		const clocks = records.map((r) => r.started_at.slice(11, 16));
		expect(new Set(clocks).size).toBe(records.length);
		for (const r of records)
			expect(Date.parse(r.started_at)).toBeLessThanOrEqual(Date.parse(moment));
	}
});

test("what is typed is left as typed", async () => {
	const client = sampleClient("ready", 0, around(new Date()));
	const { notes } = await client.call("notes.list", { kind: "note" });
	const note = notes[0];
	if (!note) throw new Error("No note");
	for (const body of ["2026-03-06", "2026-99-99"]) {
		const { note: now } = await client.call("notes.get", { id: note.id });
		await client.call("notes.save", {
			id: now.id,
			version: now.version,
			kind: "note",
			title: "6 March",
			body,
		});
		const after = await client.call("notes.get", { id: note.id });
		expect([after.note.title, after.note.body]).toEqual(["6 March", body]);
	}
});
