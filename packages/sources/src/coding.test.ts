import { expect, test } from "bun:test";
import { refusal, session } from "./coding.ts";

test("a refusal's reason is not cut where it repeats the harness's words", () => {
	const reason = "Read what I wrote when the user said:\nuse the kettle";
	expect(
		refusal(
			`The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\n${reason}\n\nNote: The user's next message may say more.`,
		),
	).toBe(reason);
});

const events = (id: string, texts: string[]) => [
	...session({
		id,
		title: undefined,
		folder: undefined,
		origin: "main",
		messages: texts.map((text, index) => ({
			id: `m${index}`,
			role: "user" as const,
			at: "2026-03-01T09:00:00Z",
			text,
		})),
	}),
];

test("a session with nothing said is counted", () => {
	expect(events("s", [])).toEqual([
		{ type: "unknown", what: "skipped:empty-session" },
	]);
});

test("a session that is no record is reported without its content", () => {
	expect(events("s".repeat(100_000), ["private words"])).toEqual([
		{ type: "failed", reason: "The session does not fit a record." },
	]);
});

test("ids the database refuses are replaced, and stay distinct", () => {
	const raw = ["m", "m\0", "m\ud800", "m\ud801", "m\ufffd"];
	const found = ["s\0", "s"].map((id) => {
		const [event] = session({
			id,
			title: undefined,
			folder: undefined,
			origin: "main",
			messages: raw.map((message) => ({
				id: message,
				role: "user" as const,
				at: "2026-03-01T09:00:00Z",
				text: "a",
			})),
		});
		if (event?.type !== "record") throw new Error("No record.");
		return event.record;
	});
	const ids = found[0]?.parts.map((part) => part.externalId) ?? [];
	expect(new Set(ids).size).toBe(raw.length);
	expect([ids[0], ids[4]]).toEqual(["m", "m\ufffd"]);
	expect(found[0]?.externalId).not.toBe(found[1]?.externalId);
	const all = found.flatMap((r) => [
		r.externalId,
		...r.parts.map((part) => part.externalId),
	]);
	expect(all.filter((id) => /[\0\p{Surrogate}]/u.test(id))).toEqual([]);
});
