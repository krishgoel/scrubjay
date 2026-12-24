import { timestamp } from "@scrubjay/core";
import { z } from "zod";

// Only what the parser needs; zod drops the rest.
const text = z.string().nullish();

export const conversation = z.object({
	uuid: z.string().min(1),
	name: text,
	created_at: timestamp,
	updated_at: timestamp.nullish(),
	// Messages are checked one by one, so a bad one does not lose the chat.
	chat_messages: z.array(z.unknown()),
});

export const message = z.object({
	uuid: z.string().min(1),
	sender: z.enum(["human", "assistant"]),
	created_at: timestamp,
	/** A copy of the text blocks, and all that old exports have. */
	text,
	content: z
		.array(
			z.object({
				type: z.string(),
				text,
				name: text,
				input: z.object({ content: text, file_text: text }).nullish(),
			}),
		)
		.nullish(),
	attachments: z
		.array(z.object({ file_name: text, extracted_content: text }))
		.nullish(),
	files: z.array(z.object({ file_name: text })).nullish(),
});

export type Message = z.infer<typeof message>;
