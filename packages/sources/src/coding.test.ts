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

const marker = "[scrubjay:routine]";
const origin = (...messages: [role: "user" | "assistant", text: string][]) => {
	const [event] = session({
		id: "s",
		title: undefined,
		folder: undefined,
		messages: messages.map(([role, text], index) => ({
			id: `m${index}`,
			role,
			at: `2026-03-01T09:00:0${index}Z`,
			text,
		})),
	});
	return event?.type === "record" && event.record.origin;
};

test.each([
	`${marker}\nSort today's notes.`,
	`Scheduled run.\r\n  ${marker}  \r\nSort today's notes.`,
])("a first user message with the routine's line: %j", (text) => {
	expect(origin(["user", text], ["assistant", "Done."])).toBe("routine");
});

test.each([
	`Why does the prompt start with ${marker}?`,
	`> ${marker}`,
	`${marker} is the marker`,
	"[Scrubjay:Routine]",
])("the marker inside a line is only mentioned: %j", (text) => {
	expect(origin(["user", text])).toBe("main");
});

test("only the person's first message can mark a session", () => {
	expect(origin(["assistant", marker])).toBe("main");
	expect(origin(["assistant", marker], ["user", "hello"])).toBe("main");
	expect(origin(["user", "hello"], ["user", marker])).toBe("main");
});

test("a long first message cannot stall the search", () => {
	const start = performance.now();
	origin(["user", `${" ".repeat(500_000)}x\n${"\n ".repeat(200_000)}`]);
	expect(performance.now() - start).toBeLessThan(2000);
});
