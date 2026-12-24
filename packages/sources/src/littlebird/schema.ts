import { origin, timestamp } from "@scrubjay/core";
import { z } from "zod";

// Only what the parser needs. zod drops every other key, which is how thinking,
// hidden content and tool calls never get in.
const text = z.string().nullish();
const row = {
	id: z.string().min(1),
	createdAt: timestamp,
	deletedAt: text,
	deleted_at: text,
};

export interface DocNode {
	type: string;
	text?: string | undefined;
	marks?: { attrs?: { href?: unknown } | undefined }[] | undefined;
	content?: DocNode[] | undefined;
}
const docNode: z.ZodType<DocNode> = z.lazy(() =>
	z.object({
		type: z.string(),
		text: z.string().optional(),
		marks: z
			.array(
				z.object({
					attrs: z.object({ href: z.unknown().optional() }).optional(),
				}),
			)
			.optional(),
		content: z.array(docNode).optional(),
	}),
);

export const project = z.object({
	id: z.string().min(1),
	name: z.string(),
	deletedAt: text,
	deleted_at: text,
});

export const meeting = z.object({
	...row,
	name: text,
	projectId: text,
	firstTranscriptAt: timestamp.nullish(),
	eventStartAt: timestamp.nullish(),
	lastTranscribedAt: timestamp.nullish(),
	endedAt: timestamp.nullish(),
	personifiedTranscript: text,
	summary: text,
	notes: docNode.nullish(),
	attendees: z
		.array(
			z.object({
				display_name: text,
				email: text,
				resource: z.boolean().nullish(),
			}),
		)
		.nullish(),
});

export const journal = z.object({
	...row,
	date: timestamp,
	text: z.string(),
});

export const thread = z.object({
	...row,
	title: text,
	origin,
	projectId: text,
});

export const message = z.object({
	...row,
	threadId: z.string().min(1),
	role: z.string(),
	content: z.string(),
	createdAtMicros: z.number().nullish(),
	/** Attachments; only their number is used. */
	fileIds: z.array(z.unknown()).nullish(),
});
