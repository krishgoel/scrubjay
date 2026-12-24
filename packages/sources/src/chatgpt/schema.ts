import { z } from "zod";

// Only what the parser needs; zod drops the rest. One odd field must not cost a
// chat or a message, so a value of the wrong shape reads as absent.
const optional = <T extends z.ZodType>(shape: T) =>
	shape.nullish().catch(undefined);
const text = optional(z.string());
const list = optional(z.array(z.unknown()));
/** Epoch seconds, milliseconds or an ISO string; read by `isoTime`. */
const time = z.unknown().optional();

export const conversation = z.object({
	id: text,
	conversation_id: text,
	title: text,
	create_time: time,
	update_time: time,
	current_node: text,
	gizmo_id: text,
	// Keys are ids the file chose, so nodes are checked one by one.
	mapping: z.custom<object>(
		(value) => typeof value === "object" && value !== null,
	),
});

export const node = z.object({
	// Kept as it is: a parent of the wrong type is a broken link, not a root.
	parent: z.unknown().optional(),
	message: z.unknown().optional(),
});

export const message = z.object({
	id: text,
	author: z.object({ role: z.string() }),
	create_time: time,
	recipient: text,
	metadata: optional(
		z.object({
			is_visually_hidden_from_conversation: optional(z.boolean()),
			attachments: list,
			model_dil_v2: optional(z.object({ fallbackMarkdown: text })),
		}),
	),
	content: z.object({
		content_type: z.string().catch("text"),
		parts: list,
		text,
	}),
});

export const part = z.object({ content_type: text, text });
export const attachment = z.object({ name: z.string().min(1) });

export type Conversation = z.infer<typeof conversation>;
export type Message = z.infer<typeof message>;
