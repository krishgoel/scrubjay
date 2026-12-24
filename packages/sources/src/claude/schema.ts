import { z } from "zod";

// Only what the parser needs; zod drops the rest. A field of the wrong type
// reads as absent, so that it never costs the chat or the message.
const text = z.string().optional().catch(undefined);
/** Entries are checked one by one, so a bad one is the only loss. */
const list = z.array(z.unknown()).optional().catch(undefined);

export const conversation = z.object({
	uuid: z.unknown().optional(),
	name: text,
	created_at: z.unknown().optional(),
	updated_at: z.unknown().optional(),
	chat_messages: list,
	/** What browser export tools call the same list. */
	messages: list,
	/** Only ChatGPT has it. */
	mapping: z.unknown().optional(),
});

export const message = z.object({
	uuid: z.unknown().optional(),
	sender: z.enum(["human", "assistant"]),
	created_at: z.unknown().optional(),
	parent_message_uuid: text,
	// Kept as they are: words in a shape we do not read must be counted.
	/** A copy of the text blocks, and all that old exports have. */
	text: z.unknown().optional(),
	content: z.unknown().optional(),
	attachments: z.unknown().optional(),
	files: z.unknown().optional(),
});

export const block = z.object({
	type: z.string(),
	text: z.unknown().optional(),
	thinking: text,
	name: text,
	input: z.unknown().optional(),
});

/** The input of a tool that writes a document. Other tools' is never read. */
export const written = z.object({
	command: text,
	content: text,
	file_text: text,
});

export const attachment = z.object({
	file_name: text,
	extracted_content: text,
});

export const file = z.object({ file_name: text });

export type Message = z.infer<typeof message>;
