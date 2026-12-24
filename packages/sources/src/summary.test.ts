import { expect, test } from "bun:test";
import type { SourceEvent } from "@scrubjay/core";
import { failures, leftOut, summarize } from "./summary.ts";

const unknown = (what: string): SourceEvent => ({ type: "unknown", what });
const failed = (reason: string): SourceEvent => ({ type: "failed", reason });
const words = (events: SourceEvent[]) => {
	const { counts } = summarize(events);
	return { left: leftOut(counts), failed: failures(counts) };
};

test.each([
	["other-branch", "messages from other versions of a chat"],
	["thread-without-messages", "chats with nothing said in them"],
	["tool-result", "tool steps and results"],
	["reasoning", "pieces of the AI's reasoning"],
	["injected-context", "hidden instructions and settings"],
	["voice-without-transcript", "pictures, audio and other media"],
	["unreadable-attachment", "attachments with no readable text"],
	["unreadable-node", "damaged entries"],
	[
		"unread-file:project",
		"other files and data, such as projects and account details",
	],
])("%s is said in plain words", (name, reason) => {
	expect(words([unknown(`skipped:${name}`)]).left).toEqual([
		{ reason, count: 1 },
	]);
});

test("nothing from a file is ever a reason", () => {
	const { left, failed: not } = words([
		unknown("part:private words"),
		unknown("role:private words"),
		unknown("skipped:private words"),
		failed("private words"),
		failed("title: invalid_type"),
	]);
	expect(left).toEqual([
		{ reason: "items of a kind Scrubjay doesn't read", count: 3 },
	]);
	expect(not).toEqual([{ reason: "entries that couldn't be read", count: 2 }]);
});

test("what was only noted is not called left out", () => {
	expect(
		words([
			unknown("branches:all-imported"),
			unknown("broken-branch:all-imported"),
			unknown("text-differs-from-parts"),
			unknown("made-id:from-node"),
		]),
	).toEqual({ left: [], failed: [] });
});

test("repeated ids come from what the parser said", () => {
	const { counts } = summarize([
		failed("repeated message id"),
		failed("repeated message id"),
	]);
	expect(counts.get("message ids repeated within one chat (a problem)")).toBe(
		2,
	);
});
