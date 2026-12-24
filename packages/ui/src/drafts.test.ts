import { expect, test } from "bun:test";
import { dropDraft, keepDraft, readDraft } from "./drafts.ts";

test("a save drops the text it sent", () => {
	const sent = { body: "First" };
	keepDraft("saved", sent);
	dropDraft("saved", sent);
	expect(readDraft("saved")).toBeUndefined();
});

test("a slow save leaves text typed since, after the page was reopened", () => {
	const sent = { body: "First" };
	keepDraft("slow", sent);
	keepDraft("slow", { body: "First, and more" });
	dropDraft("slow", sent);
	expect(readDraft("slow")).toEqual({ body: "First, and more" });
});
