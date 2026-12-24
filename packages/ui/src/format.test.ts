import { afterEach, beforeEach, expect, test } from "bun:test";
import { dayName } from "./format.ts";

const zone = process.env.TZ;
// A zone whose clocks move, so a day can be 23 or 25 hours long.
beforeEach(() => {
	process.env.TZ = "Europe/Dublin";
});
afterEach(() => {
	if (zone === undefined) delete process.env.TZ;
	else process.env.TZ = zone;
});

const name = (day: string, now: string) => dayName(day, new Date(now));
const WEEKDAY_ONLY = /^\p{L}+$/u;

test("names the last week by day, and anything older or later by date", () => {
	const now = "2026-12-25T00:10:00";
	expect(name("2026-12-25", now)).toBe("Today");
	expect(name("2026-12-24", now)).toBe("Yesterday");
	expect(name("2026-12-23", now)).toMatch(WEEKDAY_ONLY);
	expect(name("2026-12-19", now)).toMatch(WEEKDAY_ONLY);
	expect(name("2026-12-18", now)).toContain("18");
	expect(name("2026-12-26", now)).toContain("26");
	expect(name("2025-12-25", now)).toContain("2025");
});

test("counts calendar days across a change of clocks", () => {
	// Ireland moved its clocks on 29 March and 25 October 2026.
	expect(name("2026-03-28", "2026-03-29T23:30:00")).toBe("Yesterday");
	expect(name("2026-10-24", "2026-10-25T00:30:00")).toBe("Yesterday");
	expect(name("2026-03-23", "2026-03-30T00:30:00")).toContain("23");
});
