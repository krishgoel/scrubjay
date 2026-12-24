import { z } from "zod";

// Only what the parser needs; zod drops the rest. Nearly everything is optional
// because newer exports leave fields out.
const text = z.string().nullish();
/** Epoch seconds, sometimes milliseconds or an ISO string. */
const time = z.union([z.number(), z.string()]).nullish();

export const conversation = z.object({
	id: text,
	conversation_id: text,
	title: text,
	create_time: time,
	update_time: time,
	current_node: text,
	gizmo_id: text,
	// Messages are checked one by one, so a bad one does not lose the chat.
	mapping: z.record(
		z.string(),
		z.object({ parent: text, message: z.unknown().optional() }),
	),
});

export const message = z.object({
	id: text,
	author: z.object({ role: z.string() }),
	create_time: time,
	recipient: text,
	metadata: z
		.object({ is_visually_hidden_from_conversation: z.boolean().nullish() })
		.nullish(),
	content: z.object({
		content_type: z.string(),
		parts: z.array(z.unknown()).nullish(),
		text,
	}),
});

export const part = z.object({ content_type: z.string(), text });

export type Conversation = z.infer<typeof conversation>;
export type Message = z.infer<typeof message>;
