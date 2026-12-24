/** What main and the reader process say to each other. */
import { importedNote, importedRecord } from "@scrubjay/core";
import { z } from "zod";

export interface Job {
	id: number;
	/** `export` is a ChatGPT, Claude or Grok ZIP; which one is found by looking. */
	source: "claude_code" | "codex" | "pocket" | "export";
	/** The source's folder. Nothing outside it is opened. */
	root: string;
	/** A file in it; for `pocket`, one recording's folder. */
	path: string;
	/** For `export`, the other ZIPs of a split export. */
	more?: string[];
}

const event = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("record"), record: importedRecord }),
	z.strictObject({ type: z.literal("note"), note: importedNote }),
	z.strictObject({ type: z.literal("unknown"), what: z.string().max(200) }),
	z.strictObject({
		type: z.literal("failed"),
		externalId: z.string().max(300).optional(),
		reason: z.string().max(500),
	}),
]);

/** The reader has parsed hostile files, so main checks all it sends. */
export const reply = z.union([
	z.strictObject({ id: z.int(), event }),
	z.strictObject({
		id: z.int(),
		done: z.literal(true),
		/** Which export it turned out to be. */
		kind: z.enum(["chatgpt", "claude", "grok"]).optional(),
	}),
	z.strictObject({ id: z.int(), error: z.string().max(200) }),
]);
export type Reply = z.infer<typeof reply>;
