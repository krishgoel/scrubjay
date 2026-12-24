import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SourceEvent } from "@scrubjay/core";
import { failures, leftOut, summarize } from "./summary.ts";

const unknown = (what: string): SourceEvent => ({ type: "unknown", what });
const failed = (reason: string): SourceEvent => ({ type: "failed", reason });
const words = (events: SourceEvent[]) => {
	const { counts } = summarize(events);
	return { left: leftOut(counts), failed: failures(counts) };
};

const VERSIONS = "messages from other versions of a chat";
const EMPTY = "chats with nothing said in them";
const WORDLESS = "messages with no words";
const TOOLS = "tool steps and results";
const HIDDEN = "hidden instructions and settings";
const MEDIA = "pictures, audio and other media";
const ATTACHED = "attachments with no readable text";
const OTHER = "other files and data, such as projects and account details";
const DAMAGED = "damaged entries";
/** Every `skipped:` name a parser can give. */
const SKIPPED: Record<string, string> = {
	"other-branch": VERSIONS,
	"thread-without-messages": EMPTY,
	"message-without-text": WORDLESS,
	"tool-call": TOOLS,
	"tool-message": TOOLS,
	"tool-result": TOOLS,
	"tool-step": TOOLS,
	"tool-image": TOOLS,
	"search-result": TOOLS,
	"canvas-edit": TOOLS,
	"document-edit": TOOLS,
	widget: TOOLS,
	reasoning: "pieces of the AI's reasoning",
	"custom-instructions": HIDDEN,
	"hidden-message": HIDDEN,
	"injected-context": HIDDEN,
	"token-budget": HIDDEN,
	"voice-without-transcript": MEDIA,
	asset: MEDIA,
	"media-post": MEDIA,
	"unreadable-image": MEDIA,
	card: MEDIA,
	"attachment-without-text": ATTACHED,
	"nameless-file": ATTACHED,
	"unreadable-attachment": ATTACHED,
	"unreadable-file": ATTACHED,
	"unreadable-node": DAMAGED,
	"unread-file:project": OTHER,
	"unread-file:memory": OTHER,
	"unread-file:library": OTHER,
	"unread-file:feedback": OTHER,
	"unread-file:account": OTHER,
	"unread-file:other": OTHER,
	"other-data": OTHER,
	project: OTHER,
	task: OTHER,
};

const WHOLE = "whole files that couldn't be read";
const LOST = "chats that couldn't be followed";
const FORMAT = "files whose format may have changed";
/** Every reason a parser can give. */
const FAILED: Record<string, string> = {
	"repeated message id": "messages that repeat another's id",
	"message: content: invalid_type": "messages that couldn't be read",
	"conversation has no time": "chats with no date",
	"conversation is too deep": LOST,
	"conversation has no current message": LOST,
	"conversation has no message list": LOST,
	"not a Claude conversation": LOST,
	"a numbered conversations file is missing":
		"gaps where part of a split export is missing",
	"no conversations file in this export": "exports with no conversations file",
	"this export holds only memory, which is not imported":
		"memory exports, which aren't imported yet",
	"no message has a time: the export's format may differ": FORMAT,
	"most messages have no text: the export's format may differ": FORMAT,
	"One of the ZIPs holds nothing that can be imported.":
		"ZIPs with nothing that can be imported",
	"ZIP entry skipped: symlink": "files in the ZIP that were unsafe to open",
	"ZIP entry is too large": WHOLE,
	"ZIP entry does not match its checksum": WHOLE,
	"not valid JSON": WHOLE,
	"JSON has too many values": WHOLE,
	"not a list of conversations": WHOLE,
	"title: invalid_type": "entries that couldn't be read",
};

test.each(Object.entries(SKIPPED))("%s is left out as: %s", (name, reason) => {
	expect(words([unknown(`skipped:${name}`)]).left).toEqual([
		{ reason, count: 1 },
	]);
});

test.each(Object.entries(FAILED))("%s failed as: %s", (name, reason) => {
	expect(words([failed(name)]).failed).toEqual([{ reason, count: 1 }]);
});

// A new reason must be given its sentence, not fall into a general one.
test("every reason written in a parser is in these tables", () => {
	const written = [
		...["chatgpt/index", "chatgpt/content", "claude/index", "claude/content"],
		...["grok/index", "files", "detect"],
	].map((name) => readFileSync(join(import.meta.dir, `${name}.ts`), "utf8"));
	const found = written.flatMap((code) =>
		[
			/(?:failed|skipped|nothing|skipped\.push)\(\s*"([^"]+)"/g,
			/"skipped:([a-z:-]+)"/g,
			/skipped: "([a-z-]+)"/g,
			/\["[a-z_]+", "([a-z-]+)"\]/g,
			/(?:failed|nothing)\([^)]*?\?\s*"([^"]+)"\s*:\s*"([^"]+)"/g,
		].flatMap((form) =>
			[...code.matchAll(form)].flatMap((match) => match.slice(1)),
		),
	);
	expect(found.length).toBeGreaterThan(30);
	const known = { ...SKIPPED, ...FAILED };
	expect(found.filter((reason) => !Object.hasOwn(known, reason))).toEqual([]);
});

test("nothing from a file is ever a reason", () => {
	const { left, failed: not } = words([
		unknown("part:private words"),
		unknown("role:private words"),
		unknown("skipped:private words"),
		failed("private words"),
	]);
	expect(left).toEqual([
		{ reason: "items of a kind Scrubjay doesn't read", count: 3 },
	]);
	expect(not).toEqual([{ reason: "entries that couldn't be read", count: 1 }]);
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

test("a chat listed twice is one, as it will be stored", () => {
	const record = (text: string, saidAt?: string): SourceEvent => ({
		type: "record",
		record: {
			externalId: "c",
			kind: "conversation",
			origin: "main",
			title: "t",
			participants: [],
			startedAt: "2026-03-04T09:00:00Z",
			parts: [
				{ externalId: "m", role: "user", text, ...(saidAt && { saidAt }) },
			],
		},
	});
	const { counts } = summarize([
		record("", undefined),
		record("words", "2026-03-04T09:00:00Z"),
	]);
	expect(counts.get("chats: conversation")).toBe(1);
	expect(counts.get("chats with no text")).toBe(0);
	expect(counts.get("chats with no message times")).toBe(0);
});
