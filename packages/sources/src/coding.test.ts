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

test("ids hold nothing the database refuses", () => {
	const [event] = session({
		id: "s\0\ud800",
		title: undefined,
		folder: undefined,
		origin: "main",
		messages: [
			{ id: "m\0\ud800", role: "user", at: "2026-03-01T09:00:00Z", text: "a" },
		],
	});
	expect(event).toMatchObject({
		record: { externalId: "s\ufffd", parts: [{ externalId: "m\ufffd" }] },
	});
});
